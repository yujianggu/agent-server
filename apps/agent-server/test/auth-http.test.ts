import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { Readable } from 'node:stream'
import { test, expect, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { createDatabaseAccounts } from '../src/adapters/persistence/auth-accounts.js'
import { createDatabaseSessionAuth } from '../src/adapters/persistence/auth-sessions.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import type { OidcLogin } from '../src/modules/auth/oidc.js'
import type { AuthenticatedSession, SessionAuth } from '../src/modules/auth/session-auth.js'
import { createManagedAuth } from '../src/transport/http/auth.js'
import { createAgentServer } from '../src/server.js'

const publicOrigin = 'https://agent.example'
const email = 'member@example.test'
const password = 'example synthetic passphrase'

async function fixture(t: TestContext, oidc?: OidcLogin, sessionOverride?: SessionAuth) {
  const database = await openDatabase({})
  const store = new Store(database)
  const accounts = createDatabaseAccounts(database)
  const sessions = sessionOverride ?? createDatabaseSessionAuth(database)
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  await store.ensureLocalActor(actor)
  const invite = await accounts.createInvite({ email, workspaceId: actor.workspaceId, userId: actor.userId })
  if (!invite) throw new Error('Could not create fixture invitation')
  const managedAuth = createManagedAuth({ accounts, sessions, publicOrigin, oidc })
  const app = createAgentServer({ store, provider: new MockProvider({ delayMs: 5_000 }), managedAuth, publicOrigin, pollMs: 20 })
  t.onTestFinished(() => app.close())
  const origin = await app.start(0)
  function request(path: string, options: RequestInit = {}) {
    const headers = new Headers(options.headers)
    headers.set('Host', 'agent.example')
    return new Promise<Response>((resolve, reject) => {
      const req = httpRequest(origin + '/api/v1' + path, {
        method: options.method, headers: Object.fromEntries(headers), signal: options.signal ?? undefined,
      }, response => {
        const resultHeaders = new Headers()
        for (let i = 0; i < response.rawHeaders.length; i += 2) {
          resultHeaders.append(response.rawHeaders[i]!, response.rawHeaders[i + 1]!)
        }
        const body = Readable.toWeb(response) as ReadableStream<Uint8Array>
        resolve(new Response(body, { status: response.statusCode, headers: resultHeaders }))
      })
      req.on('error', reject)
      req.end(typeof options.body === 'string' ? options.body : undefined)
    })
  }
  async function sessionHeaders(cookie: string) {
    const session = await request('/auth/session', { headers: { Cookie: cookie } })
    const result = await session.json() as { data: { context: string | null } }
    return { Cookie: cookie, 'X-Agent-Session-Context': result.data.context ?? '' }
  }
  async function post(path: string, data: unknown, cookie = '', requestOrigin = publicOrigin) {
    const headers = cookie ? await sessionHeaders(cookie) : {}
    return request(path, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Origin: requestOrigin }, body: JSON.stringify(data) })
  }
  return { database, accounts, actor, token: invite.token, request, post, sessionHeaders }
}

function getCookie(response: Response, name: string) {
  const cookie = response.headers.getSetCookie().find(item => item.startsWith(name + '='))
  if (!cookie) throw new Error('Missing cookie ' + name)
  return cookie.slice(0, cookie.indexOf(';'))
}

function credential(response: Response) {
  const sessionCookie = response.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-agent_session='))
  expect(sessionCookie).toContain('HttpOnly')
  expect(sessionCookie).toContain('Secure')
  expect(sessionCookie).toContain('SameSite=Lax')
  return getCookie(response, '__Host-agent_session')
}

test('requires a managed login, establishes a cookie, and refuses cross-origin writes', async t => {
  const { token, actor, request, post, sessionHeaders } = await fixture(t)
  expect((await request('/home')).status).toBe(401)
  expect((await post('/auth/login', { email, password })).status).toBe(401)
  expect((await post('/auth/invitations/accept', { token, password }, '', 'https://other.example')).status).toBe(403)
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  const login = await post('/auth/login', { email, password })
  expect(login.status).toBe(200)
  const cookie = credential(login)
  const session = await request('/auth/session', { headers: { Cookie: cookie } })
  expect(await session.json()).toMatchObject({ data: { user: { id: actor.userId }, workspaceId: actor.workspaceId } })
  expect((await request('/home', { headers: await sessionHeaders(cookie) })).status).toBe(200)
  expect((await request('/auth/logout', { method: 'POST', headers: { Cookie: cookie } })).status).toBe(403)
  expect((await post('/auth/logout', {}, cookie)).status).toBe(200)
  expect((await request('/home', { headers: { Cookie: cookie } })).status).toBe(401)
})

test('ends an open managed SSE connection on account disable', async t => {
  const { accounts, actor, token, request, post, sessionHeaders } = await fixture(t)
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  const cookie = credential(await post('/auth/login', { email, password }))
  const headers = await sessionHeaders(cookie)
  const created = await request('/conversations', {
    method: 'POST',
    headers: { ...headers, Origin: publicOrigin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ text: 'Design an event flow', providerId: 'codex' }),
  })
  expect(created.status).toBe(201)
  const { data } = await created.json() as { data: { conversationId: string } }
  const path = '/conversations/' + data.conversationId + '/events'
  const stream = await request(path, { headers, signal: AbortSignal.timeout(2_000) })
  expect(stream.status).toBe(200)
  await accounts.setUserActive(actor.userId, false)
  await expect(stream.text()).resolves.toBeTypeOf('string')
  expect((await request(path, { headers: { Cookie: cookie } })).status).toBe(401)
})

test('revokes old login on password reset and scopes workspace selection to the authenticated member', async t => {
  const { database, accounts, token, actor, request, post, sessionHeaders } = await fixture(t)
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  const old = credential(await post('/auth/login', { email, password }))
  const reset = await accounts.createReset(email)
  expect(reset).not.toBeNull()
  const newPassword = 'another synthetic passphrase'
  expect((await post('/auth/password/reset', { token: reset!.token, password: newPassword })).status).toBe(200)
  expect((await request('/home', { headers: { Cookie: old } })).status).toBe(401)
  expect((await post('/auth/login', { email, password })).status).toBe(401)
  const cookie = credential(await post('/auth/login', { email, password: newPassword }))
  const secondWorkspace = randomUUID()
  await database.transaction(async tx => {
    await tx.rows('INSERT INTO workspaces (id) VALUES ($1)', [secondWorkspace])
    await tx.rows('INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ($1, $2)', [secondWorkspace, actor.userId])
  })
  expect((await request('/home', { headers: { Cookie: cookie } })).status).toBe(403)
  expect((await post('/auth/workspace', { workspaceId: randomUUID() }, cookie)).status).toBe(403)
  const firstSelection = await post('/auth/workspace', { workspaceId: actor.workspaceId }, cookie)
  const firstCookies = cookie + '; ' + getCookie(firstSelection, '__Host-agent_workspace')
  const staleTab = await sessionHeaders(firstCookies)
  const selected = await post('/auth/workspace', { workspaceId: secondWorkspace }, cookie)
  expect(selected.status).toBe(200)
  const selectedCookies = cookie + '; ' + getCookie(selected, '__Host-agent_workspace')
  const staleSubmit = await request('/conversations', {
    method: 'POST',
    headers: { ...staleTab, Cookie: selectedCookies, Origin: publicOrigin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ text: 'Draft from the previous workspace', providerId: 'codex' }),
  })
  expect(staleSubmit.status).toBe(409)
  expect(await staleSubmit.json()).toMatchObject({ error: { code: 'AUTH_CONTEXT_CHANGED' } })
  const home = await request('/home', { headers: await sessionHeaders(selectedCookies) })
  expect(await home.json()).toMatchObject({ data: { recent: [] } })
  await database.transaction(tx => tx.rows(
    'UPDATE workspace_memberships SET active = false WHERE workspace_id = $1 AND user_id = $2', [secondWorkspace, actor.userId],
  ))
  const blocked = await request('/home', { headers: { Cookie: selectedCookies } })
  expect(await blocked.json()).toMatchObject({ error: { code: 'AUTH_WORKSPACE_REQUIRED' } })
})

test('admits only a bound SSO subject and lets a freshly verified password account bind it explicitly', async t => {
  const issuer = 'https://idp.example'
  const subject = 'known-employee'
  const authorizationUrl = issuer + '/authorize'
  const flowCredential = 'browser-flow-credential'
  let flow: { returnTo: string; linkingSessionId?: string }
  const { actor, token, request, post } = await fixture(t, {
    async begin(returnTo, linkingSessionId) {
      flow = { returnTo, linkingSessionId }
      return { authorizationUrl, flowCredential }
    },
    async complete(callbackUrl, browserCredential) {
      expect(callbackUrl.origin).toBe(publicOrigin)
      expect(browserCredential).toBe(flowCredential)
      return { ...flow, issuer, subject, email }
    },
  })
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  async function startSso() {
    const start = await request('/auth/sso/start?returnTo=//other.example')
    expect(start.headers.get('location')).toBe(authorizationUrl)
    return getCookie(start, '__Host-agent_oidc')
  }
  const callback = '/auth/sso/callback?code=test&state=test'
  const unbound = await request(callback, { headers: { Cookie: await startSso() } })
  expect(unbound.headers.get('location')).toBe('/login?error=sso')
  const localCookie = credential(await post('/auth/login', { email, password }))
  expect((await post('/auth/sso/link', { password: 'bad' }, localCookie)).status).toBe(401)
  const linking = await post('/auth/sso/link', { password }, localCookie)
  expect(await linking.json()).toMatchObject({ data: { authorizationUrl } })
  const link = await request(callback, { headers: { Cookie: localCookie + '; ' + getCookie(linking, '__Host-agent_oidc') } })
  expect(link.headers.get('location')).toBe('/')
  const sso = await request(callback, { headers: { Cookie: await startSso() } })
  expect(sso.headers.get('location')).toBe('/')
  const state = await request('/auth/session', { headers: { Cookie: credential(sso) } })
  expect(await state.json()).toMatchObject({ data: { user: { id: actor.userId } } })
})

test('HTTP and cookie authentication work with a different SessionAuth implementation', async t => {
  const stored = new Map<string, AuthenticatedSession>()
  const fake: SessionAuth = {
    async issue(userId, accountVersion) {
      const sessionId = 'memory.session/' + randomUUID()
      const token = '% :' + sessionId
      stored.set(token, { sessionId, userId, accountVersion })
      return { credential: token, expiresAt: new Date(Date.now() + 10_000) }
    },
    async authenticate(token) { return stored.get(token) ?? null },
    async isActive(session) { return [...stored.values()].some(value => value === session) },
    async revoke(id) {
      for (const [token, session] of stored) if (session.sessionId === id) stored.delete(token)
    },
    async revokeAll(userId) {
      for (const [token, session] of stored) if (session.userId === userId) stored.delete(token)
    },
  }
  const { token, request, post, sessionHeaders } = await fixture(t, undefined, fake)
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  const cookie = credential(await post('/auth/login', { email, password }))
  expect((await request('/home', { headers: await sessionHeaders(cookie) })).status).toBe(200)
  expect((await post('/auth/logout', {}, cookie)).status).toBe(200)
  expect(stored.size).toBe(0)
})
