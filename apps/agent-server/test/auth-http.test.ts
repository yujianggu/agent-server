import { randomBytes, randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { Readable } from 'node:stream'
import { createMarketItemSchema, createMarketSourceSchema, dataDictionaryDocumentSchema, dataDictionaryImportPreviewSchema, homeOptionsSchema, homeSchema, scheduledTaskSchema, submissionSchema } from '@agent-server/protocol'
import { test, expect, vi, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { createDatabaseAccounts } from '../src/adapters/persistence/auth-accounts.js'
import { createDatabaseSessionAuth } from '../src/adapters/persistence/auth-sessions.js'
import * as gitTransport from '../src/modules/managed-skills/git-repository.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import type { TurnProvider } from '../src/modules/turns/ports/turn-provider.js'
import type { BoundExternalIdentity } from '../src/modules/auth/accounts.js'
import type { AuthenticatedSession, SessionAuth } from '../src/modules/auth/session-auth.js'
import { createManagedAuth, type ManagedLoginProvider } from '../src/transport/http/auth.js'
import { workDirectoryListSchema } from '@agent-server/protocol'
import { createWorkDirectoryApi } from '../src/transport/http/work-directories.js'
import { createDictionaryApi } from '../src/transport/http/dictionaries.js'
import { createAgentServer } from '../src/server.js'

const publicOrigin = 'https://agent.example'
const password = 'example synthetic passphrase'

async function fixture(t: TestContext, providers?: ManagedLoginProvider[], sessionOverride?: SessionAuth, provider: TurnProvider = new MockProvider({ delayMs: 5_000 }), isolated = false) {
  const database = await openDatabase({ databaseUrl: isolated ? undefined : process.env.TEST_DATABASE_URL })
  const accounts = createDatabaseAccounts(database)
  const sessions = sessionOverride ?? createDatabaseSessionAuth(database)
  const actor = { userId: randomUUID() }
  const store = new Store(database, undefined, async () => 'example')
  const email = `member+${actor.userId}@example.test`
  await store.ensureLocalActor(actor)
  const invite = await accounts.createInvite({ email, userId: actor.userId })
  if (!invite) throw new Error('Could not create fixture invitation')
  if (providers) await accounts.syncIdentityProviders(providers.map(({ providerCode, displayName, issuer }) => ({
    providerCode, displayName, issuer, adapterType: 'oidc' as const,
  })), { disableMissing: false })
  const managedAuth = createManagedAuth({ accounts, sessions, publicOrigin, providers })
  const app = createAgentServer({ store, provider, managedAuth, publicOrigin, pollMs: 20,
    workDirectories: isolated ? createWorkDirectoryApi(database) : undefined,
    dictionaries: isolated ? createDictionaryApi(database) : undefined })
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
  return { email, database, accounts, sessions, actor, token: invite.token, request, post, sessionHeaders }
}

async function lastLogin(database: Awaited<ReturnType<typeof openDatabase>>, userId: string) {
  const [row] = await database.transaction(tx => tx.rows<{ last_login_at: Date | null }>(
    'SELECT last_login_at FROM users WHERE user_id = $1', [userId]))
  return row!.last_login_at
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
  const { email, token, actor, database, request, post, sessionHeaders } = await fixture(t)
  expect((await request('/home')).status).toBe(401)
  expect((await post('/auth/login', { email, password })).status).toBe(401)
  expect((await post('/auth/invitations/accept', { token, password }, '', 'https://other.example')).status).toBe(403)
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  expect(await lastLogin(database, actor.userId)).toBeNull()
  const login = await post('/auth/login', { email, password })
  expect(login.status).toBe(200)
  const cookie = credential(login)
  const signedInAt = await lastLogin(database, actor.userId)
  expect(signedInAt).toBeInstanceOf(Date)
  const session = await request('/auth/session', { headers: { Cookie: cookie } })
  const { data } = await session.json() as { data: object }
  expect(data).toMatchObject({ user: { id: actor.userId, username: expect.any(String), avatarKey: null, platformRole: 'member' }, context: expect.any(String) })
  expect(data).not.toHaveProperty('workspaceId')
  expect(data).not.toHaveProperty('workspaces')
  expect((await post('/auth/workspace', {}, cookie)).status).toBe(404)
  expect(await lastLogin(database, actor.userId)).toEqual(signedInAt)
  expect((await request('/home', { headers: await sessionHeaders(cookie) })).status).toBe(200)
  expect((await request('/auth/logout', { method: 'POST', headers: { Cookie: cookie } })).status).toBe(403)
  expect((await post('/auth/logout', {}, cookie)).status).toBe(200)
  expect((await request('/home', { headers: { Cookie: cookie } })).status).toBe(401)
})

test('accepts normalized usernames and emails for the same local account', async t => {
  const { email, token, actor, accounts, request, post } = await fixture(t)
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  const username = (await accounts.activeUser(actor.userId))!.username
  const sessionBody = async (login: Response) => {
    expect(login.status).toBe(200)
    const session = await request('/auth/session', { headers: { Cookie: credential(login) } })
    return session.json()
  }
  for (const input of [
    { identifier: ` ${username.toUpperCase()} `, password },
    { identifier: ` ${email.toUpperCase()} `, password },
    { email, password },
  ]) {
    expect(await sessionBody(await post('/auth/login', input))).toMatchObject({ data: { user: { id: actor.userId, username } } })
  }
  expect((await post('/auth/login', { identifier: username, email, password })).status).toBe(400)
  expect((await post('/auth/login', { email: username, password })).status).toBe(400)
  expect((await post('/auth/login', { identifier: 'invalid@', password })).status).toBe(400)

  expect(await accounts.setUserActive(actor.userId, false)).toBe(true)
  for (const identifier of [username, email, randomUUID()]) {
    const response = await post('/auth/login', { identifier, password })
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: { code: 'AUTH_INVALID_CREDENTIALS' } })
  }
})

test('charges both login identifiers against the same account rate limit', async t => {
  const { email, token, actor, accounts, post } = await fixture(t)
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  const username = (await accounts.activeUser(actor.userId))!.username
  const wrongPassword = 'incorrect test password'
  for (let attempt = 0; attempt < 5; attempt++) {
    expect((await post('/auth/login', { identifier: username, password: wrongPassword })).status).toBe(401)
    expect((await post('/auth/login', { email, password: wrongPassword })).status).toBe(401)
  }
  for (const identifier of [username, email]) {
    const blocked = await post('/auth/login', { identifier, password })
    expect(blocked.status).toBe(429)
    expect(await blocked.json()).toMatchObject({ error: { code: 'AUTH_RATE_LIMIT' } })
  }
})

test('restricts the administration area to the authenticated administrator account', async t => {
  const { email, token, accounts, request, post, sessionHeaders } =
    await fixture(t, undefined, undefined, undefined, true)
  const path = '/admin/skills/sources?kind=skill'
  expect((await request(path)).status).toBe(401)

  await post('/auth/invitations/accept', { token, password })
  const memberCookie = credential(await post('/auth/login', { email, password }))
  const member = await request('/auth/session', { headers: { Cookie: memberCookie } })
  expect(await member.json()).toMatchObject({ data: { canAccessAdmin: false } })
  const memberHeaders = await sessionHeaders(memberCookie)
  expect((await request(path, { headers: { ...memberHeaders, 'X-User-Email': 'yuwujian@lixiang.com' } })).status).toBe(403)
  expect((await request('/admin/dictionaries', { headers: memberHeaders })).status).toBe(403)

  const administrator = 'yuwujian@lixiang.com'
  const invite = await accounts.createInvite({ email: administrator })
  expect((await post('/auth/invitations/accept', { token: invite!.token, password })).status).toBe(200)
  const adminCookie = credential(await post('/auth/login', { email: administrator, password }))
  const initial = await (await request('/auth/session', { headers: { Cookie: adminCookie } })).json() as { data: { canAccessAdmin: boolean; user: { id: string } } }
  expect(initial.data.canAccessAdmin).toBe(false)
  expect(await accounts.setPlatformRole(initial.data.user.id, 'admin')).toBe(true)
  const admin = await request('/auth/session', { headers: { Cookie: adminCookie } })
  expect(await admin.json()).toMatchObject({ data: { canAccessAdmin: true } })
  const adminHeaders = await sessionHeaders(adminCookie)
  const sources = await request(path, { headers: adminHeaders })
  expect(sources.status).toBe(200)
  expect(await sources.json()).toMatchObject({ data: { sources: [] } })
  expect((await request('/admin/skills/sources?kind=plugin', { headers: adminHeaders })).ok).toBe(false)

  const directories = '/admin/work-directories'
  const contents = async (response: Response) => workDirectoryListSchema.parse((await response.json() as { data: unknown }).data)
  expect((await request(directories)).status).toBe(401)
  expect((await request(directories, { headers: memberHeaders })).status).toBe(403)
  const emptyList = await contents(await request(directories, { headers: adminHeaders }))
  expect(emptyList.items).toEqual([])
  expect(emptyList.types.map(type => type.code)).toContain('skill_repo_dir')

  const dirTypeCode = 'chat_artifact_dir'
  await post('/admin/dictionaries/sys_server_dir_type/values', { code: dirTypeCode, name: '聊天文件' }, adminCookie)
  const createDirectory = (type: string, path: string, cookie = adminCookie) =>
    post(directories, { dirTypeCode: type, directoryPath: path }, cookie)
  expect((await createDirectory(dirTypeCode, 'records', memberCookie)).status).toBe(403)
  expect((await createDirectory('not_a_dictionary_value', 'records')).status).toBe(400)
  const createdRow = await createDirectory(dirTypeCode, 'records')
  expect(createdRow.status).toBe(201)
  const [first] = (await contents(createdRow)).items
  expect(first).toMatchObject({ id: expect.stringMatching(/^[1-9][0-9]*$/), dirTypeCode, directoryPath: 'records' })
  expect((await createDirectory(dirTypeCode, 'records')).status).toBe(201)
  const target = directories + '/' + first!.id
  expect((await request(target, { headers: memberHeaders })).status).toBe(403)
  expect(await (await request(target, { headers: adminHeaders })).json()).toMatchObject({ data: first })
  const editDirectory = (type: string, path: string) => request(target, {
    method: 'PUT', headers: { ...adminHeaders, Origin: publicOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ dirTypeCode: type, directoryPath: path }),
  })
  expect((await editDirectory('not_a_dictionary_value', 'other')).status).toBe(400)
  const directoryUpdate = await editDirectory('skill_repo_dir', 'relative/skills')
  expect(directoryUpdate.status).toBe(200)
  expect((await contents(directoryUpdate)).items).toContainEqual(expect.objectContaining({ id: first!.id, dirTypeCode: 'skill_repo_dir', directoryPath: 'relative/skills' }))
  expect((await request(directories + '/9223372036854775808', { headers: adminHeaders })).status).toBe(400)
  const removed = await request(target, { method: 'DELETE', headers: { ...adminHeaders, Origin: publicOrigin } })
  expect(removed.status).toBe(200)
  const remaining = (await contents(removed)).items
  expect(remaining).toHaveLength(1)
  expect(remaining[0]).toMatchObject({ dirTypeCode, directoryPath: 'records' })
  expect(remaining[0]!.id).not.toBe(first!.id)
  expect((await request(target, { headers: adminHeaders })).status).toBe(404)
  expect((await editDirectory('skill_repo_dir', 'other')).status).toBe(404)

  const dictionaryPath = '/admin/dictionaries'
  const created = await post(dictionaryPath, { code: 'SKILL_SETTINGS', name: '技能设置', structure: 'flat' }, adminCookie)
  expect(created.status).toBe(201)
  expect((await post(dictionaryPath + '/SKILL_SETTINGS/values', {
    code: 'page_size', name: '分页大小', valueJson: 24,
  }, adminCookie)).status).toBe(201)
  expect((await post(dictionaryPath + '/SKILL_SETTINGS/values', {
    code: 'private_option', name: '停用选项', enabled: false,
  }, adminCookie)).status).toBe(201)
  const publicRead = await request('/dictionaries/SKILL_SETTINGS', { headers: memberHeaders })
  expect(publicRead.status).toBe(200)
  expect(await publicRead.json()).toMatchObject({ data: { code: 'SKILL_SETTINGS', values: [{ code: 'page_size', valueJson: 24 }] } })
  expect((await post(dictionaryPath, { code: 'OTHER', name: '其他', structure: 'flat' }, memberCookie)).status).toBe(403)

  const typePath = dictionaryPath + '/SKILL_SETTINGS'
  const exported = await request(typePath + '/export', { headers: adminHeaders })
  const document = dataDictionaryDocumentSchema.parse((await exported.json() as { data: unknown }).data)
  const changes = { ...document, type: { ...document.type, values: document.type.values.map(value =>
    value.code === 'page_size' ? { ...value, valueJson: 48 } : value) } }
  const preview = await post(dictionaryPath + '/import/preview', changes, adminCookie)
  expect(preview.status).toBe(200)
  const { updated, revision } = dataDictionaryImportPreviewSchema.parse((await preview.json() as { data: unknown }).data)
  expect(updated).toBe(1)
  const imported = await post(dictionaryPath + '/import', { document: changes, revision }, adminCookie)
  expect(imported.status).toBe(200)
  expect((await post(dictionaryPath + '/import', { document: changes, revision }, adminCookie)).status).toBe(409)
  expect((await request(typePath + '/values/private_option', { method: 'DELETE', headers: { ...adminHeaders, Origin: publicOrigin } })).status).toBe(200)
  const afterImport = await request(typePath, { headers: adminHeaders })
  expect(await afterImport.json()).toMatchObject({ data: { values: [{ code: 'page_size', valueJson: 48 }] } })

  expect((await request(typePath, { method: 'DELETE', headers: { ...memberHeaders, Origin: publicOrigin } })).status).toBe(403)
  expect((await request(typePath, { method: 'DELETE', headers: { ...adminHeaders, Origin: 'https://other.example' } })).status).toBe(403)
  const revisionBefore = afterImport.headers.get('ETag')
  expect(revisionBefore).toMatch(/^"[a-f0-9]{64}"$/)
  const update = await request(typePath, {
    method: 'PATCH', headers: { ...adminHeaders, Origin: publicOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '另一窗口修改' }),
  })
  expect(update.status).toBe(200)
  const remove = (etag: string) => request(typePath, {
    method: 'DELETE', headers: { ...adminHeaders, Origin: publicOrigin, 'If-Match': etag },
  })
  expect((await remove(revisionBefore!)).status).toBe(412)
  const latest = await request(typePath, { headers: adminHeaders })
  const deleted = await remove(latest.headers.get('ETag')!)
  expect(deleted.status).toBe(200)
  expect(await deleted.json()).toMatchObject({ data: 'SKILL_SETTINGS' })
  expect((await request('/dictionaries/SKILL_SETTINGS', { headers: memberHeaders })).status).toBe(404)
})

test('platform administrators configure sources across enabled market dictionary kinds', async t => {
  const { email, token, actor, accounts, request, post, sessionHeaders } =
    await fixture(t, undefined, undefined, undefined, true)
  await post('/auth/invitations/accept', { token, password })
  const cookie = credential(await post('/auth/login', { email, password }))
  const path = '/admin/market/sources'
  const create = (kind: string, sourceCode: string) => post(path, {
    sourceCode, kind, name: sourceCode, gitProvider: 'github', repoUrl: 'https://github.com/example/catalog', defaultBranch: 'main',
  }, cookie)
  expect((await request(path)).status).toBe(401)
  expect((await create('plugin', 'unmanaged')).status).toBe(403)
  expect(await accounts.setPlatformRole(actor.userId, 'admin')).toBe(true)
  const headers = await sessionHeaders(cookie)
  const patch = (url: string, body: object) => request(url, {
    method: 'PATCH', headers: { ...headers, Origin: publicOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const dictionary = await request('/dictionaries/market_kinds', { headers })
  expect(await dictionary.json()).toMatchObject({ data: { values: [
    { code: 'skill', name: 'skill市场' }, { code: 'plugin', name: 'plugin市场' },
  ] } })
  expect((await create('skill', 'source-skill')).status).toBe(201)
  expect((await create('plugin', 'source-plugin')).status).toBe(201)
  expect(await (await request(path, { headers })).json()).toMatchObject({ data: { canManage: true, sources: [
    { sourceCode: 'source-plugin', kind: 'plugin' }, { sourceCode: 'source-skill', kind: 'skill' },
  ] } })
  expect((await patch('/admin/dictionaries/market_kinds/values/plugin', { enabled: false })).status).toBe(200)
  expect((await create('plugin', 'unavailable')).status).toBe(400)
  expect((await patch(path + '/source-skill', { kind: 'plugin' })).status).toBe(400)
  expect((await patch(path + '/source-plugin', { name: 'existing' })).status).toBe(200)
  expect((await patch('/admin/dictionaries/market_kinds', { enabled: false })).status).toBe(200)
  expect((await create('skill', 'disabled')).status).toBe(400)
  expect((await request('/admin/dictionaries/market_kinds', { method: 'DELETE', headers: { ...headers, Origin: publicOrigin } })).status).toBe(200)
  expect((await create('skill', 'missing')).status).toBe(400)
  expect((await request('/admin/market/items?kind=plugin', { headers })).status).toBe(404)
})

test('only platform administrators can probe trusted official repository addresses', async t => {
  const { email, token, actor, accounts, post } = await fixture(t, undefined, undefined, undefined, true)
  await post('/auth/invitations/accept', { token, password })
  const cookie = credential(await post('/auth/login', { email, password }))
  const path = '/admin/market/sources/test-connection'
  const source = { gitProvider: 'gitlab', repoUrl: 'https://untrusted.invalid/group/skills', kind: 'skill',
    sourceType: 'repository', check: 'read' }
  expect((await post(path, source, cookie)).status).toBe(403)
  expect(await accounts.setPlatformRole(actor.userId, 'admin')).toBe(true)
  expect((await post(path, { ...source, repoUrl: 'file:///tmp/skills' }, cookie)).status).toBe(400)
  expect(await (await post(path, source, cookie)).json()).toMatchObject({ error: { code: 'MARKET_REPOSITORY_HOST_UNTRUSTED' } })
})

test('only platform source configuration exposes the official plugin username and never its token', async t => {
  const { email, token, actor, accounts, request, post, sessionHeaders, database } =
    await fixture(t, undefined, undefined, undefined, true)
  await post('/auth/invitations/accept', { token, password })
  const cookie = credential(await post('/auth/login', { email, password }))
  const headers = await sessionHeaders(cookie)
  const path = '/admin/market/sources'
  expect((await request(path, { headers })).status).toBe(403)
  expect(await accounts.setPlatformRole(actor.userId, 'admin')).toBe(true)
  vi.stubEnv('AGENT_MARKET_TOKEN_KEY', randomBytes(32).toString('base64url'))
  t.onTestFinished(() => { vi.unstubAllEnvs() })
  const auth = { username: 'plugin-operator', token: randomUUID() }
  const created = await post(path, {
    sourceCode: 'official-plugin', name: '官方插件', sourceType: 'official', kind: 'plugin',
    gitProvider: 'gitlab', repoUrl: 'https://git.example.org/group/plugins', credential: auth,
  }, cookie)
  expect(created.status).toBe(201)
  const list = async (url: string) => {
    const response = await request(url, { headers })
    expect(response.status).toBe(200)
    return response.json()
  }
  const admin = await list(path)
  expect(admin).toMatchObject({ data: { sources: [{ gitUsername: auth.username, credentialConfigured: true }] } })
  const other = [await created.json(), await list('/market/sources?kind=plugin'), await list('/admin/plugins/sources')]
  expect(JSON.stringify(other)).not.toContain(auth.username)
  for (const secret of [auth.token, 'git_credential_ciphertext']) {
    expect(JSON.stringify([admin, ...other])).not.toContain(secret)
  }
  await database.transaction(tx => tx.run('UPDATE market_sources SET git_credential_ciphertext = $1', ['broken']))
  const broken = await list(path)
  expect(broken).toMatchObject({ data: { sources: [{ credentialConfigured: true }] } })
  expect(JSON.stringify(broken)).not.toContain(auth.username)
})

test('platform administrators can change source type but only delete unused repository sources', async t => {
  const { email, token, actor, accounts, request, post, sessionHeaders } =
    await fixture(t, undefined, undefined, undefined, true)
  await post('/auth/invitations/accept', { token, password })
  const cookie = credential(await post('/auth/login', { email, password }))
  const path = '/admin/market/sources'
  const headers = { ...await sessionHeaders(cookie), Origin: publicOrigin, 'Content-Type': 'application/json' }
  const patch = (code: string, input: object) => request(path + '/' + code, { method: 'PATCH', headers, body: JSON.stringify(input) })
  const remove = (code: string) => request(path + '/' + code, { method: 'DELETE', headers })
  expect((await remove('test-official')).status).toBe(403)
  expect(await accounts.setPlatformRole(actor.userId, 'admin')).toBe(true)
  const unconfigured = { sourceCode: 'test-official', name: '官方测试', sourceType: 'official', kind: 'skill' }
  expect((await post(path, unconfigured, cookie)).status).toBe(400)
  const official = { ...unconfigured, gitProvider: 'gitlab', repoUrl: 'https://git.example.org/group/skills' }
  vi.stubEnv('AGENT_MARKET_TOKEN_KEY', randomBytes(32).toString('base64url'))
  t.onTestFinished(() => { vi.unstubAllEnvs() })
  const auth = { username: 'synthetic-bot', token: randomUUID() }
  expect((await post(path, official, cookie)).status).toBe(409)
  const created = await post(path, { ...official, credential: auth }, cookie)
  expect(created.status).toBe(201)
  const response = await created.json()
  expect(response).toMatchObject({ data: { ...official, defaultBranch: null, credentialConfigured: true } })
  const listed = await (await request(path, { headers })).json()
  expect(listed).toMatchObject({ data: { sources: [{ credentialConfigured: true, deletionBlocker: 'official' }] } })
  for (const secret of [auth.username, auth.token, 'git_credential_ciphertext']) {
    expect(JSON.stringify([response, listed])).not.toContain(secret)
  }
  const probe = path + '/test-connection'
  const binding = { ...official, name: undefined, check: 'read' }
  vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', 'git.example.org')
  const transport = vi.spyOn(gitTransport, 'probeManagedRemote').mockResolvedValue(undefined)
  t.onTestFinished(() => { transport.mockRestore() })
  const url = official.repoUrl + '.git'
  expect(await (await post(probe, { ...binding, check: 'write' }, cookie)).json())
    .toEqual({ success: true, data: { reachable: true, writable: true } })
  expect(transport).toHaveBeenLastCalledWith(url, auth, 'write')
  const replacement = { ...auth, token: randomUUID() }
  expect((await post(probe, { ...binding, credential: replacement }, cookie)).status).toBe(200)
  expect(transport).toHaveBeenLastCalledWith(url, replacement, 'read')
  expect((await post(probe, { ...binding, sourceType: 'repository' }, cookie)).status).toBe(200)
  expect(transport).toHaveBeenLastCalledWith(url, undefined, 'read')
  transport.mockRejectedValueOnce(new gitTransport.GitSkillUnavailable())
  expect(await (await post(probe, { ...binding, check: 'write' }, cookie)).json())
    .toMatchObject({ error: { code: 'MARKET_GIT_WRITE_UNAVAILABLE' } })
  const mismatch = await post(probe, { ...binding, repoUrl: 'https://github.com/other/skills' }, cookie)
  expect(await mismatch.json()).toMatchObject({ error: { code: 'MARKET_GIT_CREDENTIAL_REQUIRED' } })
  expect((await post(probe, { ...binding, sourceType: 'repository', credential: auth }, cookie)).status).toBe(400)
  expect((await post(probe, { ...binding, sourceType: 'repository', check: 'write' }, cookie)).status).toBe(400)
  expect(transport).toHaveBeenCalledTimes(4)
  const subtree = { sourceType: 'repository', kind: 'skill', gitProvider: 'github', check: 'read',
    repoUrl: 'https://github.com/team/catalog/tree/dev/docs', defaultBranch: 'dev' }
  expect((await post(probe, subtree, cookie)).status).toBe(200)
  expect(transport).toHaveBeenLastCalledWith('https://github.com/team/catalog.git', undefined, 'read')
  expect((await post(path, { ...official, credential: auth, sourceCode: 'duplicate', name: '重复官方来源' }, cookie)).status).toBe(409)
  expect((await post('/admin/skills/sources', { ...official, sourceCode: 'legacy-official' }, cookie)).status).toBe(400)
  expect((await request('/admin/skills/sources/test-official', { method: 'PATCH', headers, body: JSON.stringify({ name: '拒绝' }) })).status).toBe(409)
  expect((await request('/admin/skills/sources/test-official', { method: 'DELETE', headers })).status).toBe(404)
  expect((await patch('test-official', { name: '新名称', enabled: false })).status).toBe(200)
  expect((await patch('test-official', { sourceType: 'repository' })).status).toBe(400)
  const repository = { sourceType: 'repository', gitProvider: 'github', repoUrl: 'https://github.com/example/entries.git', defaultBranch: 'main' }
  const changed = await patch('test-official', repository)
  expect(await changed.json()).toMatchObject({ data: { sourceType: 'repository', repoUrl: 'https://github.com/example/entries' } })
  expect((await patch('test-official', { sourceType: 'official' })).status).toBe(409)
  const reverted = await patch('test-official', { sourceType: 'official', credential: auth })
  expect(await reverted.json()).toMatchObject({ data: { sourceType: 'official', defaultBranch: 'main' } })
  const blocked = await remove('test-official')
  expect(blocked.status).toBe(409)
  expect(await blocked.json()).toMatchObject({ error: { code: 'MARKET_OFFICIAL_SOURCE_DELETE_FORBIDDEN', message: '官方来源不支持删除。' } })
  expect(await (await request(path, { headers })).json()).toMatchObject({
    data: { sources: [{ sourceCode: 'test-official', enabled: false, credentialConfigured: true, deletionBlocker: 'official' }] },
  })
  expect((await post(path, { ...repository, sourceCode: 'unused', name: '空仓库', kind: 'skill' }, cookie)).status).toBe(201)
  expect(await (await remove('unused')).json()).toMatchObject({ data: { sourceCode: 'unused' } })
  expect((await remove('unused')).status).toBe(404)

  expect((await post(path, { ...repository, sourceCode: 'repo', name: '测试仓库', kind: 'skill' }, cookie)).status).toBe(201)
  expect((await post('/admin/skills/items', { kind: 'skill', sourceCode: 'repo', title: '草稿', summary: '引用来源', repoPath: 'skills/example' }, cookie)).status).toBe(201)
  for (const response of [await patch('repo', { sourceType: 'official' }), await remove('repo')]) {
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'MARKET_SOURCE_IN_USE' } })
  }
})

test('only platform admins can delete or unlist the exact external skill card they reviewed', async t => {
  const { email, token, actor, accounts, request, post, sessionHeaders } = await fixture(t, undefined, undefined, undefined, true)
  await post('/auth/invitations/accept', { token, password })
  const cookie = credential(await post('/auth/login', { email, password }))
  const path = '/admin/skills/items'
  const input = { sourceCode: 'repo', kind: 'skill', title: '示例', repoPath: 'example', summary: '外部技能' }
  const expected = { sourceCode: input.sourceCode, title: input.title, repoPath: input.repoPath, repoPathType: 'directory',
    repoRefType: null, repoRef: null, skillCode: 'example', status: 'draft', expectedVersion: null }
  const headers = { ...await sessionHeaders(cookie), Origin: publicOrigin, 'Content-Type': 'application/json' }
  const remove = (id: string, body: object = expected) => {
    const json = JSON.stringify(body)
    return request(path + '/' + id, { method: 'DELETE', headers: { ...headers, 'Content-Length': String(Buffer.byteLength(json)) }, body: json })
  }
  expect((await remove('1')).status).toBe(403)
  expect(await accounts.setPlatformRole(actor.userId, 'admin')).toBe(true)
  expect((await post('/admin/skills/sources', { sourceCode: 'repo', kind: 'skill', name: '样例', gitProvider: 'github',
    repoUrl: 'https://github.com/example/skills', defaultBranch: 'main' }, cookie)).status).toBe(201)
  const create = async () => {
    const result = await post(path, input, cookie)
    expect(result.status).toBe(201)
    return (await result.json() as { data: { id: string } }).data.id
  }
  const id = await create()
  expect((await remove(randomUUID())).status).toBe(400)
  expect((await remove(id, {})).status).toBe(400)
  expect((await remove(id, { ...expected, expectedVersion: undefined })).status).toBe(400)
  for (const stale of [{ sourceCode: 'other' }, { skillCode: 'other' }, { title: '过期' }, { repoPath: 'old' },
    { repoRefType: 'tag', repoRef: 'v1' }, { status: 'unlisted' }, { expectedVersion: 1 }]) {
    expect(await (await remove(id, { ...expected, ...stale })).json()).toMatchObject({ error: { code: 'MARKET_ITEM_CHANGED' } })
  }
  expect(await (await remove(id)).json()).toEqual({ success: true, data: { id } })
  const replacement = await create()
  expect(replacement).not.toBe(id)
  expect((await remove(id)).status).toBe(404)
  expect((await request(path + '/' + replacement, { headers })).status).toBe(200)

  const patch = (body: object) => request(path + '/' + replacement, { method: 'PATCH', headers, body: JSON.stringify(body) })
  const readCard = async () => (await (await request(path + '/' + replacement, { headers })).json() as { data: { revision: string } }).data
  const draft = await readCard()
  expect((await patch({ status: 'published' })).status).toBe(400)
  expect((await patch({ status: 'published', expectedRevision: draft.revision })).status).toBe(200)
  const published = await readCard()
  expect((await patch({ status: 'unlisted' })).status).toBe(400)
  expect((await patch({ status: 'unlisted', expectedRevision: published.revision })).status).toBe(400)
  const snapshot = { ...expected, status: 'published', expectedVersion: null }
  const unlist = (review: object) => patch({ status: 'unlisted', expected: review })
  expect((await unlist({ ...snapshot, status: 'draft' })).status).toBe(400)
  expect((await patch({ repoPath: 'changed', expectedRevision: published.revision })).status).toBe(200)
  expect(await (await unlist(snapshot)).json()).toMatchObject({ error: { code: 'MARKET_ITEM_CHANGED' } })
  expect(await (await request(path + '/' + replacement, { headers })).json()).toMatchObject({ data: { status: 'published' } })
  expect((await unlist({ ...snapshot, repoPath: 'changed' })).status).toBe(200)
})

test('paginates and filters the platform’s skill market cards in the administration area', async t => {
  const { actor, database, accounts, request, post, sessionHeaders } =
    await fixture(t, undefined, undefined, undefined, true)
  const email = 'operations@example.test'
  const invitation = await accounts.createInvite({ email })
  expect((await post('/auth/invitations/accept', { token: invitation!.token, password })).status).toBe(200)
  const adminLogin = credential(await post('/auth/login', { email, password }))
  const session = await (await request('/auth/session', { headers: { Cookie: adminLogin } })).json() as { data: { user: { id: string } } }
  expect(await accounts.setPlatformRole(session.data.user.id, 'admin')).toBe(true)
  const headers = await sessionHeaders(adminLogin)
  const store = new Store(database, undefined, async (_, input) => input.repoPath)
  const outside = { userId: randomUUID() }
  await store.ensureLocalActor(outside)
  async function addSource(owner: typeof actor, sourceCode: string, kind: 'skill' | 'plugin') {
    await store.market.createSource(owner, createMarketSourceSchema.parse({
      enabled: true,
      sourceCode, kind, name: sourceCode, gitProvider: 'github', repoUrl: 'https://github.com/example/catalog', defaultBranch: 'main',
    }))
  }
  function addCard(owner: typeof actor, sourceCode: string, title: string, extra: object = {}) {
    return store.market.createItem(owner, createMarketItemSchema.parse({
      sourceCode, title, kind: 'skill', summary: '市场卡片', repoPath: 'packages/' + randomUUID(), ...extra,
    }))
  }
  await addSource(actor, 'source-one', 'skill')
  await addSource(actor, 'source-two', 'skill')
  await addSource(actor, 'plugin-source', 'plugin')
  await addSource(outside, 'outside-source', 'skill')
  const first = await addCard(actor, 'source-one', '质量复盘')
  const second = await addCard(actor, 'source-one', '工程报告', { tags: ['复盘'] })
  await addCard(actor, 'source-one', '出库复盘', { status: 'published' })
  await addCard(actor, 'source-two', '预发布复盘')
  await addCard(actor, 'plugin-source', '插件复盘', { kind: 'plugin' })
  await addCard(outside, 'outside-source', '另一用户发布的复盘')

  const path = '/admin/skills/items?kind=skill&limit=1&sourceCode=source-one&status=draft&q=' + encodeURIComponent('复盘')
  const pageOne = await request(path + '&page=1', { headers })
  const pageTwo = await request(path + '&page=99', { headers })
  expect(pageOne.status).toBe(200)
  expect(pageTwo.status).toBe(200)
  const one = await pageOne.json() as { data: { total: number; page: number; items: { id: string }[] } }
  const two = await pageTwo.json() as typeof one
  expect(one.data).toMatchObject({ total: 2, page: 1, items: [{ deletionBlocker: null, installationCount: 0 }] })
  expect(two.data).toMatchObject({ total: 2, page: 2, items: [expect.any(Object)] })
  expect(new Set([...one.data.items, ...two.data.items].map(item => item.id))).toEqual(new Set([first.id, second.id]))
  const all = await request('/admin/skills/items?page=1&limit=20&q=' + encodeURIComponent('复盘'), { headers })
  expect(await all.json()).toMatchObject({ data: { total: 5, page: 1, items: expect.arrayContaining([
    expect.objectContaining({ status: 'published', deletionBlocker: 'published', installationCount: 0 }),
  ]) } })
  await store.market.sourceSync.enqueue({ userId: session.data.user.id }, 'source-one')
  expect(await (await request(path + '&page=1', { headers })).json()).toMatchObject({
    data: { items: [{ deletionBlocker: 'sync', installationCount: 0 }] },
  })
  const empty = await request('/admin/skills/items?page=5&q=no-matching-cards', { headers })
  expect(await empty.json()).toMatchObject({ data: { total: 0, page: 1, items: [] } })
  expect((await request(path + '&page=0', { headers })).status).toBe(400)
  expect((await request('/admin/skills/items?kind=plugin&page=1', { headers })).status).toBe(403)
  expect((await request('/admin/skills/items?page=1&cursor=abc', { headers })).status).toBe(400)
  const legacy = await request(path, { headers })
  expect(await legacy.json()).toMatchObject({ data: { nextCursor: expect.any(String), categories: [] } })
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
  const otherInvite = await accounts.createInvite({ email: otherEmail })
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
  const newInvite = await accounts.createInvite({ email: newEmail })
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

test('lets signed-in members submit Codex work while isolating their projects, chats and tasks', async t => {
  const { email, token, actor, accounts, request, post, sessionHeaders } = await fixture(t)
  const otherEmail = `another+${actor.userId}@example.test`
  const invite = await accounts.createInvite({ email: otherEmail })
  if (!invite) throw new Error('Could not create second fixture invitation')
  const submit = (path: string, headers: Awaited<ReturnType<typeof sessionHeaders>>, body: object) => request(path, {
    method: 'POST', headers: { ...headers, Origin: publicOrigin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify(body),
  })
  async function submitMemberWork(user: { email: string; token: string }) {
    expect((await post('/auth/invitations/accept', { token: user.token, password })).status).toBe(200)
    const login = await post('/auth/login', { email: user.email, password })
    expect(login.status).toBe(200)
    const headers = await sessionHeaders(credential(login))
    const options = await request('/home/options', { headers })
    expect(options.status).toBe(200)
    const { personalProject, available, models } = homeOptionsSchema.parse((await options.json() as { data: unknown }).data)
    expect(available).toBe(true)
    expect(models).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'mock-standard' })]))

    const chat = await submit('/conversations', headers, {
      text: 'Start my chat', providerId: 'codex', modelId: 'mock-standard', projectId: personalProject.id,
    })
    expect(chat.status).toBe(201)
    const { conversationId } = submissionSchema.parse((await chat.json() as { data: unknown }).data)
    const task = await submit('/tasks', headers, { name: 'My task', prompt: 'Run my task', startAt: '2030-01-01T00:00:00Z', timeZone: 'UTC', frequency: 'once' })
    expect(task.status).toBe(201)
    const { id: taskId } = scheduledTaskSchema.parse((await task.json() as { data: unknown }).data)
    expect((await submit(`/tasks/${taskId}/run`, headers, {})).status).toBe(202)
    return { headers, projectId: personalProject.id, conversationId, taskId }
  }
  const owner = await submitMemberWork({ email, token })
  const other = await submitMemberWork({ email: otherEmail, token: invite.token })
  expect((await request(`/home/options?projectId=${owner.projectId}`, { headers: other.headers })).status).toBe(403)
  expect((await submit(`/conversations/${owner.conversationId}/turns`, other.headers, { text: 'Continue another member’s chat' })).status).toBe(404)
  expect((await submit(`/tasks/${owner.taskId}/run`, other.headers, {})).status).toBe(404)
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

test('revokes old login on password reset and refuses to reuse the previous session context', async t => {
  const { email, accounts, token, request, post, sessionHeaders } = await fixture(t)
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  const old = credential(await post('/auth/login', { email, password }))
  const staleHeaders = await sessionHeaders(old)
  const reset = await accounts.createReset(email)
  expect(reset).not.toBeNull()
  const newPassword = 'another synthetic passphrase'
  expect((await post('/auth/password/reset', { token: reset!.token, password: newPassword })).status).toBe(200)
  expect((await request('/home', { headers: { Cookie: old } })).status).toBe(401)
  expect((await post('/auth/login', { email, password })).status).toBe(401)
  const cookie = credential(await post('/auth/login', { email, password: newPassword }))
  expect((await request('/home', { headers: { Cookie: cookie } })).status).toBe(409)
  const staleSubmit = await request('/conversations', {
    method: 'POST',
    headers: { ...staleHeaders, Cookie: cookie, Origin: publicOrigin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ text: 'Draft from the previous session', providerId: 'codex' }),
  })
  expect(staleSubmit.status).toBe(409)
  expect(await staleSubmit.json()).toMatchObject({ error: { code: 'AUTH_CONTEXT_CHANGED' } })
  const home = await request('/home', { headers: await sessionHeaders(cookie) })
  expect(await home.json()).toMatchObject({ data: { recent: [] } })
})

test('admits only a bound SSO subject and lets a freshly verified password account bind it explicitly', async t => {
  const issuer = 'https://idp.example'
  const subject = `known-employee-${randomUUID()}`
  const authorizationUrl = issuer + '/authorize'
  const flowCredential = 'browser-flow-credential'
  let flow: { returnTo: string; linkingSessionId?: string }
  const { email, actor, token, request, post, database } = await fixture(t, [{ providerCode: 'default', displayName: '企业登录', issuer, legacy: true, login: {
    async begin(returnTo, linkingSessionId) {
      flow = { returnTo, linkingSessionId }
      return { authorizationUrl, flowCredential }
    },
    async complete(callbackUrl, browserCredential) {
      expect(callbackUrl.origin).toBe(publicOrigin)
      expect(browserCredential).toBe(flowCredential)
      return { ...flow, issuer, subject, email }
    },
  } }])
  expect((await post('/auth/invitations/accept', { token, password })).status).toBe(200)
  async function startSso(returnTo: string) {
    const start = await request('/auth/sso/start?' + new URLSearchParams({ returnTo }))
    expect(start.headers.get('location')).toBe(authorizationUrl)
    return getCookie(start, '__Host-agent_oidc')
  }
  const callback = '/auth/sso/callback?code=test&state=test'
  const unbound = await request(callback, { headers: { Cookie: await startSso('//other.example') } })
  expect(flow!.returnTo).toBe('/')
  expect(unbound.headers.get('location')).toBe('/login?error=sso_unbound')
  const localCookie = credential(await post('/auth/login', { email, password }))
  const byPassword = await lastLogin(database, actor.userId)
  expect((await post('/auth/sso/link', { password: 'bad' }, localCookie)).status).toBe(401)
  const linking = await post('/auth/sso/link', { password }, localCookie)
  expect(await linking.json()).toMatchObject({ data: { authorizationUrl } })
  const link = await request(callback, { headers: { Cookie: localCookie + '; ' + getCookie(linking, '__Host-agent_oidc') } })
  expect(link.headers.get('location')).toBe('/')
  const binding = await database.transaction(tx => tx.rows(
    'SELECT created_by_user_id, updated_by_user_id FROM external_identities WHERE issuer = $1 AND subject = $2', [issuer, subject],
  ))
  expect(binding).toEqual([{ created_by_user_id: actor.userId, updated_by_user_id: actor.userId }])
  expect(await lastLogin(database, actor.userId)).toEqual(byPassword)
  const sso = await request(callback, { headers: { Cookie: await startSso('/auto-skill') } })
  expect((await lastLogin(database, actor.userId))!.getTime()).toBeGreaterThan(byPassword!.getTime())
  expect(sso.headers.get('location')).toBe('/auto-skill')
  const state = await request('/auth/session', { headers: { Cookie: credential(sso) } })
  expect(await state.json()).toMatchObject({ data: { user: { id: actor.userId } } })
  const triggerHistory = '/intent-recognition/trigger-history'
  const redirected = await request(callback, { headers: { Cookie: await startSso(triggerHistory) } })
  expect(redirected.headers.get('location')).toBe(triggerHistory)
  const expertLink = '/experts/9223372036854775807?tab=bindings'
  const expert = await request(callback, { headers: { Cookie: await startSso(expertLink) } })
  expect(expert.headers.get('location')).toBe(expertLink)
  const conversationLink = '/c/9223372036854775807?view=full'
  const conversation = await request(callback, { headers: { Cookie: await startSso(conversationLink) } })
  expect(conversation.headers.get('location')).toBe(conversationLink)
  await startSso('/c/' + randomUUID())
  expect(flow!.returnTo).toBe('/')
  const chatProject = '/chat?project=' + randomUUID()
  const chat = await request(callback, { headers: { Cookie: await startSso(chatProject) } })
  expect(chat.headers.get('location')).toBe(chatProject)
})

test.for(['inactive account', 'database failure'])('preserves the previous browser session when finalizing the new login fails: %s', async (failure, t) => {
  const { email, actor, token, request, post, database, accounts, sessions } = await fixture(t)
  await post('/auth/invitations/accept', { token, password })
  const originalCookie = credential(await post('/auth/login', { email, password }))
  const otherEmail = `second+${actor.userId}@example.test`
  const invite = await accounts.createInvite({ email: otherEmail })
  const other = await accounts.acceptInvite(invite!.token, password)
  const issued = vi.spyOn(sessions, 'issue')
  const record = accounts.recordSuccessfulLogin
  vi.spyOn(accounts, 'recordSuccessfulLogin').mockImplementationOnce(async (userId, version) => {
    if (failure === 'database failure') throw new Error('simulated database error')
    await accounts.setUserActive(userId, false)
    return record(userId, version)
  })

  const login = await post('/auth/login', { email: otherEmail, password }, originalCookie)
  expect(login.status).toBe(failure === 'database failure' ? 500 : 401)
  expect(login.headers.getSetCookie()).toEqual([])
  expect(issued).toHaveBeenCalledOnce()
  const grant = await issued.mock.results[0]!.value
  expect(await sessions.authenticate(grant.credential)).toBeNull()
  expect(await lastLogin(database, other!.userId)).toBeNull()
  const current = await request('/auth/session', { headers: { Cookie: originalCookie } })
  expect(await current.json()).toMatchObject({ data: { user: { id: actor.userId } } })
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

test('handles independent third-party accounts and password-confirmed removal in the current session', async t => {
  function makeProvider(code: string): ManagedLoginProvider {
    const issuer = 'https://' + code + '.example'
    let linkingSessionId: string | undefined
    return { providerCode: code, displayName: code.toUpperCase(), issuer, login: {
      async begin(_returnTo, sessionId) {
        linkingSessionId = sessionId
        return { authorizationUrl: issuer + '/authorize', flowCredential: code }
      },
      async complete(url, credential) {
        expect(credential).toBe(code)
        return { returnTo: '/', issuer: url.searchParams.get('testIssuer') ?? issuer, subject: '42', linkingSessionId }
      },
    } }
  }
  const { email, token, request, post, actor } = await fixture(t, ['alpha', 'beta'].map(makeProvider), undefined, undefined, true)
  async function session(cookie = '') {
    const res = await request('/auth/session', { headers: { Cookie: cookie } })
    const result = await res.json() as { data: { canUnlinkSso: boolean; externalIdentities: BoundExternalIdentity[] } }
    return result.data
  }
  expect(await session()).toMatchObject({
    ssoProviders: [{ providerCode: 'alpha', displayName: 'ALPHA' }, { providerCode: 'beta', displayName: 'BETA' }],
    externalIdentities: [], canUnlinkSso: false,
  })
  expect((await request('/auth/sso/start')).status).toBe(404)
  expect((await request('/auth/sso/unknown/start')).status).toBe(404)
  await post('/auth/invitations/accept', { token, password })
  const cookie = credential(await post('/auth/login', { email, password }))
  for (const code of ['alpha', 'beta']) {
    const callback = '/auth/sso/' + code + '/callback'
    async function linkCookie() {
      const linking = await post('/auth/sso/' + code + '/link', { password }, cookie)
      expect(await linking.json()).toMatchObject({ data: { authorizationUrl: 'https://' + code + '.example/authorize' } })
      return getCookie(linking, '__Host-agent_oidc_' + code)
    }
    expect((await request(callback, { headers: { Cookie: await linkCookie() } })).headers.get('location')).toBe('/login?error=sso_link')
    const wrongIssuer = await request(callback + '?testIssuer=https://other.example', { headers: { Cookie: cookie + '; ' + await linkCookie() } })
    expect(wrongIssuer.headers.get('location')).toBe('/login?error=sso')
    const linked = await request(callback, { headers: { Cookie: cookie + '; ' + await linkCookie() } })
    expect(linked.headers.get('location')).toBe('/')
    const start = await request('/auth/sso/' + code + '/start')
    const login = await request(callback, { headers: { Cookie: getCookie(start, '__Host-agent_oidc_' + code) } })
    expect(await session(credential(login))).toMatchObject({ user: { id: actor.userId } })
  }
  const owner = await session(cookie)
  expect(owner.canUnlinkSso).toBe(true)
  expect(owner.externalIdentities).toHaveLength(2)
  expect(owner.externalIdentities).toEqual(expect.arrayContaining(['alpha', 'beta'].map(providerCode =>
    expect.objectContaining({ providerCode, displayName: providerCode.toUpperCase(), subject: '42', id: expect.any(String) }))))
  const { id } = owner.externalIdentities.find(item => item.providerCode === 'alpha')!
  expect((await post('/auth/sso/unlink', { id, password })).status).toBe(401)
  expect((await post('/auth/sso/unlink', { id, password: 'incorrect' }, cookie)).status).toBe(401)
  expect((await post('/auth/sso/unlink', { id, password }, cookie)).status).toBe(200)
  expect((await session(cookie)).externalIdentities).toEqual([expect.objectContaining({ providerCode: 'beta' })])
  const start = await request('/auth/sso/alpha/start')
  const callback = await request('/auth/sso/alpha/callback', { headers: { Cookie: getCookie(start, '__Host-agent_oidc_alpha') } })
  expect(callback.headers.get('location')).toBe('/login?error=sso_unbound')
})

test.for(['unbind', 'disable source'])('revokes an unissued browser login after a concurrent %s', async (action, t) => {
  const issuer = 'https://sso.example'
  const { actor, accounts, database, sessions, request, post, token } = await fixture(t, [{
    providerCode: 'enterprise', displayName: '企业登录', issuer, login: {
      async begin() { return { flowCredential: 'credential', authorizationUrl: issuer + '/authorize' } },
      async complete() { return { issuer, subject: '42', returnTo: '/' } },
    },
  }], undefined, undefined, true)
  await post('/auth/invitations/accept', { token, password })
  const { userId } = actor
  const { authVersion } = (await accounts.activeUser(userId))!
  expect(await accounts.bindExternalIdentity({ userId, authVersion, issuer, subject: '42' })).toBe(true)
  const originalIssue = sessions.issue
  let issuedCredential = ''
  vi.spyOn(sessions, 'issue').mockImplementationOnce(async (...args) => {
    const grant = await originalIssue(...args)
    issuedCredential = grant.credential
    if (action === 'unbind') {
      const [binding] = await accounts.listExternalIdentities(userId)
      expect(await accounts.unbindExternalIdentity({ userId, authVersion, id: binding!.id })).toBe(true)
    } else {
      await accounts.syncIdentityProviders([])
    }
    return grant
  })
  const start = await request('/auth/sso/enterprise/start')
  const callback = await request('/auth/sso/enterprise/callback', {
    headers: { Cookie: getCookie(start, '__Host-agent_oidc_enterprise') },
  })
  expect(callback.headers.get('location')).toBe('/login?error=sso')
  expect(callback.headers.getSetCookie().some(cookie => cookie.startsWith('__Host-agent_session='))).toBe(false)
  expect(issuedCredential).not.toBe('')
  expect(await sessions.authenticate(issuedCredential)).toBeNull()
  expect(await lastLogin(database, userId)).toBeNull()
})

test('updates only the current account profile and preserves its login and audit identities', async t => {
  const { email, token, actor, request, post, sessionHeaders, database } = await fixture(t)
  await post('/auth/invitations/accept', { token, password })
  const cookie = credential(await post('/auth/login', { email, password }))
  const headers = { ...await sessionHeaders(cookie), Origin: publicOrigin, 'Content-Type': 'application/json' }
  const save = (body: object, override = {}) => request('/auth/profile', {
    method: 'PUT', headers: { ...headers, ...override }, body: JSON.stringify(body),
  })
  const profile = { displayName: '个人显示名', avatarKey: 'profile/avatar-1.png' }
  expect((await save(profile, { Cookie: '' })).status).toBe(401)
  expect((await save(profile, { 'X-Agent-Session-Context': 'stale' })).status).toBe(409)
  expect((await save({ ...profile, platformRole: 'admin' })).status).toBe(400)
  expect((await save({ ...profile, userId: 'other' })).status).toBe(400)
  expect((await save({ ...profile, avatarKey: 'https://example.test/a.png' })).status).toBe(400)
  expect((await save({ ...profile, avatarKey: '../x' })).status).toBe(400)
  expect((await save({ ...profile, displayName: 'x'.repeat(256) })).status).toBe(400)
  const before = await database.transaction(tx => tx.rows('SELECT username, auth_version, platform_role FROM users WHERE user_id = $1', [actor.userId]))
  expect((await save(profile)).status).toBe(200)
  const updated = await request('/auth/session', { headers: { Cookie: cookie } })
  expect(await updated.json()).toMatchObject({ data: { user: { id: actor.userId, ...profile } } })
  const duplicate = randomUUID()
  await new Store(database).ensureLocalActor({ userId: duplicate })
  expect((await save({ ...profile, displayName: duplicate })).status).toBe(409)
  expect((await save({ ...profile, avatarKey: null })).status).toBe(200)
  expect(await database.transaction(tx => tx.rows('SELECT username, auth_version, platform_role, avatar_key, updated_by_user_id FROM users WHERE user_id = $1', [actor.userId])))
    .toEqual([{ ...before[0], avatar_key: null, updated_by_user_id: actor.userId }])
})

test('plugin admin pages scope reads and reviewed deletions to plugin cards only', async t => {
  const { email, token, actor, accounts, request, post, sessionHeaders } = await fixture(t, undefined, undefined, undefined, true)
  await post('/auth/invitations/accept', { token, password })
  const cookie = credential(await post('/auth/login', { email, password }))
  const headers = { ...await sessionHeaders(cookie), Origin: publicOrigin, 'Content-Type': 'application/json' }
  const path = '/admin/plugins/items'
  expect((await request(path, { headers })).status).toBe(403)
  expect(await accounts.setPlatformRole(actor.userId, 'admin')).toBe(true)
  expect((await post('/admin/plugins/sources', { sourceCode: 'repo', kind: 'plugin', name: '插件', gitProvider: 'github',
    repoUrl: 'https://github.com/example/plugins', defaultBranch: 'main', pluginsRoot: 'plugins' }, cookie)).status).toBe(201)
  const input = { sourceCode: 'repo', kind: 'plugin', title: '示例', repoPath: 'example', summary: '外部插件' }
  const result = await post(path, input, cookie)
  expect(result.status).toBe(201)
  const { data: card } = await result.json() as { data: { id: string; pluginCode: string; revision: string } }
  expect((await request(path + '?kind=skill&page=1', { headers })).status).toBe(403)
  expect(await (await request(path + '?page=1&q=example', { headers })).json()).toMatchObject({
    data: { items: [{ id: card.id, pluginCode: 'example', installationCount: 0, deletionBlocker: null }], total: 1 },
  })
  expect((await request('/admin/skills/items/' + card.id, { headers })).status).toBe(404)
  const snapshot = { sourceCode: 'repo', title: input.title, repoPath: input.repoPath, repoPathType: 'directory',
    repoRefType: null, repoRef: null, pluginCode: card.pluginCode, status: 'published', expectedVersion: null }
  const submit = (method: string, value: object) => {
    const body = JSON.stringify(value)
    return request(path + '/' + card.id, { method, headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body)) }, body })
  }
  expect((await submit('PATCH', { category: '办公' })).status).toBe(400)
  expect((await submit('PATCH', { status: 'published' })).status).toBe(400)
  expect((await submit('PATCH', { status: 'published', expectedRevision: card.revision })).status).toBe(200)
  expect((await submit('PATCH', { status: 'unlisted' })).status).toBe(400)
  expect((await submit('PATCH', { status: 'unlisted', expectedRevision: card.revision })).status).toBe(400)
  expect((await submit('PATCH', { category: '办公', expectedRevision: card.revision })).status).toBe(409)
  const unlist = (expected: object) => submit('PATCH', { status: 'unlisted', expected })
  expect((await unlist({ ...snapshot, skillCode: 'example' })).status).toBe(400)
  expect((await unlist({ ...snapshot, expectedVersion: undefined })).status).toBe(400)
  for (const change of [{ expectedVersion: 1 }, { title: '过期' }, { pluginCode: null }]) {
    expect(await (await unlist({ ...snapshot, ...change })).json()).toMatchObject({ error: { code: 'MARKET_ITEM_CHANGED' } })
  }
  expect((await unlist(snapshot)).status).toBe(200)
  expect((await submit('DELETE', { ...snapshot, status: 'unlisted', expectedVersion: undefined })).status).toBe(400)
  expect((await submit('DELETE', { ...snapshot, status: 'unlisted', expectedVersion: 1 })).status).toBe(409)
  expect((await submit('DELETE', { ...snapshot, status: 'unlisted' })).status).toBe(200)
})
