import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { feishuOAuthConfig } from '../src/adapters/library-auth/config.js'
import { createFeishuOAuth } from '../src/adapters/library-auth/service.js'
import { createDatabaseSessionAuth } from '../src/adapters/persistence/auth-sessions.js'
import { openDatabase, type Database } from '../src/adapters/persistence/database.js'
import { sessionCookie } from '../src/transport/http/auth-boundary.js'
import { createFeishuOAuthHttp } from '../src/transport/http/library-feishu-auth.js'

const origin = 'https://workspace.example.invalid'
const configEnv = {
  AGENT_FEISHU_APP_ID: 'cli_test123',
  AGENT_FEISHU_APP_SECRET: 'example-app-secret',
  AGENT_FEISHU_TENANT_KEY: 'company_test',
  AGENT_FEISHU_TOKEN_KEY: Buffer.alloc(32, 7).toString('base64url'),
}
const config = () => feishuOAuthConfig(configEnv, origin)!
const access = 'example-only-user-access-token'
const refresh = 'example-only-refresh-token'
const subject = 'ou_example_subject'
let database: Database

beforeAll(async () => {
  database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
}, 20_000)

afterAll(async () => {
  await database?.close()
})

async function member() {
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  await database.transaction(async (tx) => {
    await tx.rows('INSERT INTO workspaces (workspace_id) VALUES ($1)', [actor.workspaceId])
    await tx.rows('INSERT INTO users (user_id, display_name) VALUES ($1, $1)', [actor.userId])
    await tx.rows('INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ($1, $2)', [actor.workspaceId, actor.userId])
  })
  const sessions = createDatabaseSessionAuth(database)
  const grant = await sessions.issue(actor.userId, 1)
  const session = (await sessions.authenticate(grant.credential))!
  return { actor, session, sessions, credential: grant.credential }
}

function fakeFeishu({ tenantKey = configEnv.AGENT_FEISHU_TENANT_KEY, accessLifetime = 7_200, openId = subject } = {}) {
  return vi.fn<typeof fetch>(async (url, init) => {
    if (url === 'https://open.feishu.cn/open-apis/authen/v1/user_info') {
      return Response.json({ code: 0, data: { open_id: openId, tenant_key: tenantKey } })
    }
    expect(url).toBe('https://accounts.feishu.cn/oauth/v3/token')
    const body = new URLSearchParams(init?.body as URLSearchParams)
    const refreshing = body.get('grant_type') === 'refresh_token'
    if (refreshing) expect(body.get('refresh_token')).toBe(refresh)
    return Response.json({
      code: 0,
      access_token: refreshing ? 'example-new-access' : access,
      expires_in: refreshing ? 7_200 : accessLifetime,
      refresh_token: refreshing ? 'example-new-refresh' : refresh,
      refresh_token_expires_in: 86_400,
      token_type: 'Bearer',
    })
  })
}

function callback(authorizationUrl: string, code = 'test-feishu-code') {
  return { state: new URL(authorizationUrl).searchParams.get('state')!, code }
}

describe('Feishu library OAuth', () => {
  it('enables OAuth only with a complete HTTPS and authenticated encryption configuration', () => {
    expect(feishuOAuthConfig({}, origin)).toBeUndefined()
    expect(() => feishuOAuthConfig(configEnv, 'http://localhost:8787')).toThrow()
    expect(() => feishuOAuthConfig({ ...configEnv, AGENT_FEISHU_TOKEN_KEY: 'wrong' }, origin)).toThrow()
    expect(() => feishuOAuthConfig({ ...configEnv, AGENT_FEISHU_SCOPES: 'invalid/scope' }, origin)).toThrow()
    expect(config().redirectUri).toBe(origin + '/api/v1/library/feishu/callback')
  })

  it('binds PKCE and single-use state to the exact active session and protects stored grants', async () => {
    const { actor, session, sessions } = await member()
    const fetcher = fakeFeishu()
    const oauth = createFeishuOAuth(database, config(), { fetch: fetcher })
    const authorizationUrl = await oauth.begin(actor, session)
    const params = new URL(authorizationUrl).searchParams
    expect(new URL(authorizationUrl).origin).toBe('https://accounts.feishu.cn')
    expect(params.get('code_challenge_method')).toBe('S256')
    expect(params.get('target_tenant')).toBe(configEnv.AGENT_FEISHU_TENANT_KEY)
    expect(params.get('scope')?.split(' ')).toContain('offline_access')
    const second = await sessions.issue(actor.userId, 1)
    const otherSession = (await sessions.authenticate(second.credential))!
    expect(await oauth.complete(callback(authorizationUrl), otherSession)).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
    expect(await oauth.complete(callback(authorizationUrl), session)).toBe(true)
    expect(await oauth.complete(callback(authorizationUrl), session)).toBe(false)
    const tokenCall = fetcher.mock.calls[0]
    const body = new URLSearchParams(tokenCall?.[1]?.body as URLSearchParams)
    expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(params.get('code_challenge'))
    expect(body.get('redirect_uri')).toBe(config().redirectUri)
    expect(await oauth.getUserAccessToken(actor)).toBe(access)
    expect(await oauth.getUserAccessToken({ ...actor, workspaceId: randomUUID() })).toBeNull()
    expect(await oauth.connected(actor)).toBe(true)
    const rows = await database.transaction((tx) => tx.rows('SELECT * FROM library_feishu_grants WHERE workspace_id = $1', [actor.workspaceId]))
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain(access)
    expect(JSON.stringify(rows)).not.toContain(refresh)
  })

  it('claims a Feishu callback once even when requests race', async () => {
    const { actor, session } = await member()
    const fetcher = fakeFeishu()
    const oauth = createFeishuOAuth(database, config(), { fetch: fetcher })
    const input = callback(await oauth.begin(actor, session))
    const claims = await Promise.all([oauth.complete(input, session), oauth.complete(input, session)])
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('protects the current owner when two workspace users claim the same Feishu identity', async () => {
    const first = await member()
    const second = await member()
    const other = { ...second.actor, workspaceId: first.actor.workspaceId }
    await database.transaction(tx => tx.rows(
      'INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ($1, $2)', [other.workspaceId, other.userId],
    ))
    const oauth = createFeishuOAuth(database, config(), { fetch: fakeFeishu() })
    const link = async (actor: typeof other, session: typeof first.session) =>
      oauth.complete(callback(await oauth.begin(actor, session)), session)
    expect(await link(first.actor, first.session)).toBe(true)
    expect(await link(first.actor, first.session)).toBe(true)
    expect(await link(other, second.session)).toBe(false)
    expect(await oauth.getUserAccessToken(other)).toBeNull()
    const alternate = createFeishuOAuth(database, config(), { fetch: fakeFeishu({ openId: 'ou_other_subject' }) })
    expect(await alternate.complete(callback(await alternate.begin(other, second.session)), second.session)).toBe(true)
    expect(await link(other, second.session)).toBe(false)
    expect(await alternate.getUserAccessToken(other)).toBe(access)
    expect(await oauth.getUserAccessToken(first.actor)).toBe(access)
  })

  it('rejects revoked sessions and Feishu profiles outside the configured tenant', async () => {
    const { actor, session, sessions } = await member()
    const fetcher = fakeFeishu({ tenantKey: 'different_company' })
    const oauth = createFeishuOAuth(database, config(), { fetch: fetcher })
    const authorizationUrl = await oauth.begin(actor, session)
    expect(await oauth.complete(callback(authorizationUrl), session)).toBe(false)
    expect(await oauth.connected(actor)).toBe(false)
    const revoked = await oauth.begin(actor, session)
    await sessions.revoke(session.sessionId)
    fetcher.mockClear()
    expect(await oauth.complete(callback(revoked), session)).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rotates an expiring user grant once when multiple reads arrive together', async () => {
    const { actor, session } = await member()
    const fetcher = fakeFeishu({ accessLifetime: 1 })
    const oauth = createFeishuOAuth(database, config(), { fetch: fetcher })
    expect(await oauth.complete(callback(await oauth.begin(actor, session)), session)).toBe(true)
    const tokens = await Promise.all([oauth.getUserAccessToken(actor), oauth.getUserAccessToken(actor)])
    expect(tokens).toEqual(['example-new-access', 'example-new-access'])
    expect(fetcher.mock.calls.filter(([url]) => url === 'https://accounts.feishu.cn/oauth/v3/token')).toHaveLength(2)
  })

  it('handles expired or revoked authorization without returning an obsolete bearer', async () => {
    const { actor, session } = await member()
    const fetcher = fakeFeishu({ accessLifetime: 1 })
    const oauth = createFeishuOAuth(database, config(), { fetch: fetcher })
    expect(await oauth.complete(callback(await oauth.begin(actor, session)), session)).toBe(true)
    fetcher.mockImplementationOnce(async () => Response.json({ code: 20073 }, { status: 400 }))
    expect(await oauth.getUserAccessToken(actor)).toBeNull()
    expect(await oauth.connected(actor)).toBe(false)
    expect(await oauth.getUserAccessToken(actor)).toBeNull()
  })

  it('fails safely on upstream errors and disallows reusable state even when the exchange fails', async () => {
    const { actor, session } = await member()
    const fetcher = fakeFeishu()
    const oauth = createFeishuOAuth(database, config(), { fetch: fetcher })
    const input = callback(await oauth.begin(actor, session))
    fetcher.mockImplementationOnce(async () => Response.json({ error: access }, { status: 502 }))
    await expect(oauth.complete(input, session)).rejects.toMatchObject({ code: 'LIBRARY_FEISHU_UNAVAILABLE' })
    expect(await oauth.complete(input, session)).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('rejects cross-actor starts and refuses grants once workspace membership has been revoked', async () => {
    const { actor, session } = await member()
    const fetcher = fakeFeishu()
    const oauth = createFeishuOAuth(database, config(), { fetch: fetcher })
    await expect(oauth.begin({ ...actor, userId: randomUUID() }, session)).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' })
    expect(await oauth.complete(callback(await oauth.begin(actor, session)), session)).toBe(true)
    await database.transaction(tx => tx.rows(
      'UPDATE workspace_memberships SET active = false WHERE workspace_id = $1 AND user_id = $2',
      [actor.workspaceId, actor.userId],
    ))
    expect(await oauth.connected(actor)).toBe(false)
    expect(await oauth.getUserAccessToken(actor)).toBeNull()
    await expect(oauth.begin(actor, session)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('requires the original authenticated session cookie on the browser callback', async () => {
    const { actor, sessions, credential } = await member()
    const other = await sessions.issue(actor.userId, 1)
    const fetcher = fakeFeishu()
    const handler = createFeishuOAuthHttp(createFeishuOAuth(database, config(), { fetch: fetcher }), sessions)
    const server = createServer((request, response) => {
      const url = new URL(request.url!, origin)
      const route = request.method === 'POST' ? handler.authorize(actor, request, response)
        : url.pathname.endsWith('/status') ? handler.status(actor, response) : handler.callback(url, request, response)
      void route.catch(() => { response.writeHead(400).end() })
    })
    await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
    try {
      const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
      const originalHeaders = { Cookie: sessionCookie + '=' + credential }
      const authorize = await fetch(base + '/api/v1/library/feishu/authorize', { method: 'POST', headers: originalHeaders })
      expect(authorize.status).toBe(200)
      const flow = await database.transaction(tx => tx.rows(
        'SELECT created_by_user_id, updated_by_user_id FROM library_feishu_flows WHERE user_id = $1', [actor.userId],
      ))
      expect(flow).toEqual([{ created_by_user_id: actor.userId, updated_by_user_id: actor.userId }])
      expect((await fetch(base + '/api/v1/library/feishu/authorize', { method: 'POST' })).status).toBe(400)
      const body = await authorize.json() as { data: { url: string } }
      expect(Object.keys(body.data)).toEqual(['url'])
      const path = '/api/v1/library/feishu/callback?' + new URLSearchParams(callback(body.data.url))
      expect((await fetch(base + path + '&state=duplicate', { redirect: 'manual', headers: originalHeaders })).headers.get('location'))
        .toBe('/library?feishu=error')
      const unbound = await fetch(base + path, { redirect: 'manual' })
      expect(unbound.headers.get('location')).toBe('/library?feishu=error')
      const switched = await fetch(base + path, { redirect: 'manual', headers: { Cookie: sessionCookie + '=' + other.credential } })
      expect(switched.headers.get('location')).toBe('/library?feishu=error')
      expect(fetcher).not.toHaveBeenCalled()
      const linked = await fetch(base + path, { redirect: 'manual', headers: originalHeaders })
      expect(linked.status).toBe(303)
      expect(linked.headers.get('location')).toBe('/library?feishu=linked')
      expect(linked.headers.get('cache-control')).toBe('no-store')
      expect(linked.headers.get('referrer-policy')).toBe('no-referrer')
      const grant = await database.transaction(tx => tx.rows(
        'SELECT created_by_user_id, updated_by_user_id FROM library_feishu_grants WHERE user_id = $1', [actor.userId],
      ))
      expect(grant).toEqual([{ created_by_user_id: actor.userId, updated_by_user_id: actor.userId }])
      const status = await fetch(base + '/api/v1/library/feishu/status', { headers: originalHeaders })
      expect(await status.json()).toEqual({ success: true, data: { connected: true } })
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    }
  })
})
