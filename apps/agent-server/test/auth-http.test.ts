import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { Readable } from 'node:stream'
import { homeSchema, submissionSchema } from '@agent-server/protocol'
import { test, expect, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { createDatabaseAccounts } from '../src/adapters/persistence/auth-accounts.js'
import { createDatabaseSessionAuth } from '../src/adapters/persistence/auth-sessions.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import type { TurnProvider } from '../src/modules/turns/ports/turn-provider.js'
import type { OidcLogin } from '../src/modules/auth/oidc.js'
import type { AuthenticatedSession, SessionAuth } from '../src/modules/auth/session-auth.js'
import { createManagedAuth } from '../src/transport/http/auth.js'
import { createAgentServer } from '../src/server.js'

const publicOrigin = 'https://agent.example'
const password = 'example synthetic passphrase'

async function fixture(t: TestContext, oidc?: OidcLogin, sessionOverride?: SessionAuth, provider: TurnProvider = new MockProvider({ delayMs: 5_000 }), restrictExecution = false) {
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  const accounts = createDatabaseAccounts(database)
  const sessions = sessionOverride ?? createDatabaseSessionAuth(database)
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  const executionUserId = restrictExecution ? actor.userId : undefined
  const store = new Store(database, executionUserId)
  const email = `member+${actor.userId}@example.test`
  await store.ensureLocalActor(actor)
  const invite = await accounts.createInvite({ email, workspaceId: actor.workspaceId, userId: actor.userId })
  if (!invite) throw new Error('Could not create fixture invitation')
  const managedAuth = createManagedAuth({ accounts, sessions, publicOrigin, oidc })
  const app = createAgentServer({ store, provider, executionUserId, managedAuth, publicOrigin, pollMs: 20 })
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
  return { email, database, accounts, actor, token: invite.token, request, post, sessionHeaders }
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
  const { email, token, actor, request, post, sessionHeaders } = await fixture(t)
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

test('publishes the personal project separately and assigns it on the first message', async t => {
  const { email, token, actor, accounts, request, post, sessionHeaders } = await fixture(t)
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  const cookie = credential(await post('/auth/login', { email, password }))
  const headers = await sessionHeaders(cookie)
  const home = homeSchema.parse((await (await request('/home', { headers })).json() as { data: unknown }).data)
  expect(home).toMatchObject({
    personalProject: { id: expect.any(String), name: '个人聊天' },
    projects: [], personal: { items: [] },
  })
  const personal = home.personalProject
  expect(await (await request('/home/options', { headers })).json()).toMatchObject({
    data: { personalProject: personal, projects: [] },
  })
  expect(await (await request('/projects', { headers })).json()).toMatchObject({ data: [] })

  const submission = await request('/conversations', {
    method: 'POST',
    headers: { ...headers, Origin: publicOrigin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ text: 'Start a personal conversation', providerId: 'codex' }),
  })
  expect(submission.status).toBe(201)
  const { conversationId } = submissionSchema.parse((await submission.json() as { data: unknown }).data)
  expect(await (await request('/conversations/' + conversationId, { headers })).json()).toMatchObject({
    data: { conversation: { projectId: personal.id, projectName: '个人聊天', projectKind: 'personal' } },
  })
  expect(await (await request('/conversations?view=personal', { headers })).json()).toMatchObject({
    data: { items: [{ id: conversationId, projectId: personal.id }] },
  })

  const otherEmail = `private+${actor.userId}@example.test`
  const otherInvite = await accounts.createInvite({ workspaceId: actor.workspaceId, email: otherEmail })
  expect((await post('/auth/invitations/accept', { token: otherInvite!.token, password })).status).toBe(200)
  const otherCookie = credential(await post('/auth/login', { email: otherEmail, password }))
  const otherHeaders = await sessionHeaders(otherCookie)
  expect((await request('/conversations/' + conversationId, { headers: otherHeaders })).status).toBe(404)
  expect((await request('/conversations', {
    method: 'POST',
    headers: { ...otherHeaders, Origin: publicOrigin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ text: 'Try another user’s project', providerId: 'codex', projectId: personal.id }),
  })).status).toBe(403)
  const otherHome = homeSchema.parse((await (await request('/home', { headers: otherHeaders })).json() as { data: unknown }).data)
  expect(otherHome.personalProject.id).not.toBe(personal.id)
  expect(otherHome.personal.items).toEqual([])
})

test('audits account activation, session changes and password reset as the verified user', async t => {
  const { email, token, actor, accounts, database, post } = await fixture(t)
  const { userId } = actor
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  const cookie = credential(await post('/auth/login', { email, password }))
  expect((await post('/auth/logout', {}, cookie)).status).toBe(200)
  const reset = await accounts.createReset(email)
  expect((await post('/auth/password/reset', { token: reset!.token, password: randomUUID() })).status).toBe(200)

  const audit = await database.transaction(async (tx) => ({
    user: (await tx.rows('SELECT created_by_user_id, updated_by_user_id FROM users WHERE user_id = $1', [userId]))[0],
    credentials: (await tx.rows('SELECT created_by_user_id, updated_by_user_id FROM local_credentials WHERE user_id = $1', [userId]))[0],
    session: (await tx.rows('SELECT created_by_user_id, updated_by_user_id FROM auth_sessions WHERE user_id = $1', [userId]))[0],
    tokens: await tx.rows('SELECT created_by_user_id, updated_by_user_id FROM auth_account_tokens WHERE user_id = $1', [userId]),
  }))
  expect(audit).toEqual({
    user: { created_by_user_id: 'system', updated_by_user_id: userId },
    credentials: { created_by_user_id: userId, updated_by_user_id: userId },
    session: { created_by_user_id: userId, updated_by_user_id: userId },
    tokens: [
      { created_by_user_id: 'system', updated_by_user_id: userId },
      { created_by_user_id: 'system', updated_by_user_id: userId },
    ],
  })

  const newEmail = `new+${actor.userId}@example.test`
  const newInvite = await accounts.createInvite({ email: newEmail, workspaceId: actor.workspaceId })
  expect((await post('/auth/invitations/accept', { token: newInvite!.token, password })).status).toBe(200)
  const [newUser] = await database.transaction(tx => tx.rows(
    'SELECT u.user_id AS id, u.created_by_user_id, u.updated_by_user_id FROM users u JOIN local_credentials c ON c.user_id = u.user_id WHERE c.email = $1',
    [newEmail],
  ))
  expect(newUser).toMatchObject({ created_by_user_id: newUser?.id, updated_by_user_id: newUser?.id })
})

test('rejects model requests when the session is revoked during catalog discovery', async t => {
  let catalogCalls = 0
  let entered!: () => void
  let release!: () => void
  const bothWaiting = new Promise<void>(resolve => { entered = resolve })
  const blocked = new Promise<void>(resolve => { release = resolve })
  const models = [{ id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' }]
  const provider = new MockProvider({ delayMs: 0, modelCatalog: {
    async listModels() {
      if (++catalogCalls === 2) entered()
      await blocked
      return { models }
    },
    async close() { release() },
  } })
  const { email, token, request, post, sessionHeaders } = await fixture(t, undefined, undefined, provider)
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  const cookie = credential(await post('/auth/login', { email, password }))
  const headers = await sessionHeaders(cookie)
  const options = request('/home/options', { headers })
  const submit = request('/conversations', {
    method: 'POST',
    headers: { ...headers, Origin: publicOrigin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ text: 'Check model catalog authorization', providerId: 'codex', modelId: models[0]!.id }),
  })
  try {
    await bothWaiting
    expect((await post('/auth/logout', {}, cookie)).status).toBe(200)
  } finally { release() }
  expect((await options).status).toBe(401)
  expect((await submit).status).toBe(401)
})

test('allows workspace members to sign in while reserving local Codex execution for the configured account', async t => {
  const { email, token, actor, accounts, request, post, sessionHeaders } = await fixture(t, undefined, undefined, undefined, true)
  const otherEmail = `another+${actor.userId}@example.test`
  const invite = await accounts.createInvite({ workspaceId: actor.workspaceId, email: otherEmail })
  expect((await post('/auth/invitations/accept', { token: invite!.token, password })).status).toBe(200)
  const login = await post('/auth/login', { email: otherEmail, password })
  expect(login.status).toBe(200)
  const otherCookie = credential(login)
  const headers = await sessionHeaders(otherCookie)
  expect(await (await request('/auth/session', { headers })).json()).toMatchObject({ data: { workspaceId: actor.workspaceId } })
  expect((await request('/projects', { headers })).status).toBe(200)
  expect(await (await request('/home/options', { headers })).json()).toMatchObject({ data: { available: false, models: [] } })
  expect((await request('/tasks', { headers })).status).toBe(200)

  const id = randomUUID()
  for (const [path, body] of [
    ['/conversations', { text: 'Start a chat', providerId: 'codex' }],
    [`/conversations/${id}/turns`, { text: 'Continue a chat' }],
    ['/tasks', { name: 'Test task', prompt: 'Run a task', startAt: '2030-01-01T00:00:00Z', timeZone: 'UTC', frequency: 'once' }],
    [`/tasks/${id}/run`, {}],
  ] as const) {
    const response = await request(path, {
      method: 'POST', headers: { ...headers, Origin: publicOrigin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify(body),
    })
    expect(response.status, path).toBe(403)
  }
  const update = await request(`/tasks/${id}`, {
    method: 'PATCH', headers: { ...headers, Origin: publicOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'enabled' }),
  })
  expect(update.status).toBe(403)

  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  const cookie = credential(await post('/auth/login', { email, password }))
  expect(await (await request('/home/options', { headers: await sessionHeaders(cookie) })).json()).toMatchObject({ data: { available: true } })
})

test('ends an open managed SSE connection on account disable', async t => {
  const { email, accounts, actor, token, request, post, sessionHeaders } = await fixture(t)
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
  const { email, database, accounts, token, actor, request, post, sessionHeaders } = await fixture(t)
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
    await tx.rows('INSERT INTO workspaces (workspace_id) VALUES ($1)', [secondWorkspace])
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
  const subject = `known-employee-${randomUUID()}`
  const authorizationUrl = issuer + '/authorize'
  const flowCredential = 'browser-flow-credential'
  let flow: { returnTo: string; linkingSessionId?: string }
  const { email, actor, token, request, post, database } = await fixture(t, {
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
  async function startSso(returnTo: string) {
    const start = await request('/auth/sso/start?' + new URLSearchParams({ returnTo }))
    expect(start.headers.get('location')).toBe(authorizationUrl)
    return getCookie(start, '__Host-agent_oidc')
  }
  const callback = '/auth/sso/callback?code=test&state=test'
  const unbound = await request(callback, { headers: { Cookie: await startSso('//other.example') } })
  expect(flow!.returnTo).toBe('/')
  expect(unbound.headers.get('location')).toBe('/login?error=sso')
  const localCookie = credential(await post('/auth/login', { email, password }))
  expect((await post('/auth/sso/link', { password: 'bad' }, localCookie)).status).toBe(401)
  const linking = await post('/auth/sso/link', { password }, localCookie)
  expect(await linking.json()).toMatchObject({ data: { authorizationUrl } })
  const link = await request(callback, { headers: { Cookie: localCookie + '; ' + getCookie(linking, '__Host-agent_oidc') } })
  expect(link.headers.get('location')).toBe('/')
  const binding = await database.transaction(tx => tx.rows(
    'SELECT created_by_user_id, updated_by_user_id FROM external_identities WHERE issuer = $1 AND subject = $2', [issuer, subject],
  ))
  expect(binding).toEqual([{ created_by_user_id: actor.userId, updated_by_user_id: actor.userId }])
  const sso = await request(callback, { headers: { Cookie: await startSso('/auto-skill') } })
  expect(sso.headers.get('location')).toBe('/auto-skill')
  const state = await request('/auth/session', { headers: { Cookie: credential(sso) } })
  expect(await state.json()).toMatchObject({ data: { user: { id: actor.userId } } })
  const triggerHistory = '/intent-recognition/trigger-history'
  const redirected = await request(callback, { headers: { Cookie: await startSso(triggerHistory) } })
  expect(redirected.headers.get('location')).toBe(triggerHistory)
  const chatProject = '/chat?project=' + randomUUID()
  const chat = await request(callback, { headers: { Cookie: await startSso(chatProject) } })
  expect(chat.headers.get('location')).toBe(chatProject)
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
  const { email, token, request, post, sessionHeaders } = await fixture(t, undefined, fake)
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  const cookie = credential(await post('/auth/login', { email, password }))
  expect((await request('/home', { headers: await sessionHeaders(cookie) })).status).toBe(200)
  expect((await post('/auth/logout', {}, cookie)).status).toBe(200)
  expect(stored.size).toBe(0)
})
