import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { isBuiltin } from 'node:module'
import { expect, test, type TestContext } from 'vitest'
import { adminSkillInstallationsSchema } from '@agent-server/protocol'
import { createDatabaseAccounts } from '../src/adapters/persistence/auth-accounts.js'
import { createDatabaseSessionAuth } from '../src/adapters/persistence/auth-sessions.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { withAuditUser } from '../src/audit-actor.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { createAgentServer } from '../src/server.js'
import { createManagedAuth } from '../src/transport/http/auth.js'
import { seedAdminSkillInstallations } from './admin-skill-installations-fixture.js'

const path = '/admin/skills/installations'
const publicOrigin = 'https://agent.example'

async function fixture(t: TestContext, databaseUrl?: string) {
  const db = await openDatabase({ databaseUrl })
  const accounts = createDatabaseAccounts(db)
  const sessions = createDatabaseSessionAuth(db)
  const store = new Store(db)
  const adminId = randomUUID()
  const memberId = randomUUID()
  const managedAuth = createManagedAuth({ publicOrigin, sessions, accounts })
  const app = createAgentServer({ store, managedAuth, provider: new MockProvider() })
  t.onTestFinished(() => app.close())
  for (const userId of [adminId, memberId]) await store.ensureLocalActor({ userId })
  await accounts.setPlatformRole(adminId, 'admin')
  const origin = await app.start(0)

  function request(route: string, headers: Record<string, string> = {}, method = 'GET', body?: unknown) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest(origin + '/api/v1' + route, {
        method, headers: { Host: 'agent.example', Origin: publicOrigin, ...headers },
      }, async response => {
        const chunks = []
        for await (const chunk of response) chunks.push(chunk)
        resolve({ status: response.statusCode!, body: Buffer.concat(chunks).toString('utf8') })
      })
      req.on('error', reject)
      const serialized = body === undefined ? undefined : JSON.stringify(body)
      if (serialized) req.setHeader('Content-Length', Buffer.byteLength(serialized))
      req.end(serialized)
    })
  }

  async function headersFor(userId: string) {
    const grant = await sessions.issue(userId, 1)
    const Cookie = '__Host-agent_session=' + grant.credential
    const session = await request('/auth/session', { Cookie })
    return { Cookie, 'X-Agent-Session-Context': JSON.parse(session.body).data.context as string }
  }
  return { db, request, admin: await headersFor(adminId), member: await headersFor(memberId), memberId, adminId }
}

const engines = [
  { engine: 'pglite', databaseUrl: undefined },
  ...(isBuiltin('node:sqlite') ? [{ engine: 'sqlite', databaseUrl: 'sqlite::memory:' }] : []),
]

test.for(engines)('only administrators can query user skill installations ($engine)', async ({ databaseUrl }, t) => {
  const { request, admin, member } = await fixture(t, databaseUrl)
  expect((await request(path)).status).toBe(401)
  expect((await request(path, member)).status).toBe(403)
  expect((await request(path, admin, 'DELETE')).status).toBe(404)
  for (const query of ['scope=system', 'source=system', 'scope=project&scope=user', 'page=0', 'pageSize=101',
    'keyword=%00', 'keyword=' + 'a'.repeat(121), 'userId=other']) {
    expect((await request(path + '?' + query, admin)).status, query).toBe(400)
  }
  expect(await request(path, admin)).toMatchObject({
    status: 200, body: JSON.stringify({ success: true, data: { items: [], total: 0 } }),
  })
})

test.for(engines)('lists installed snapshots by owner and location without exposing private content ($engine)', async ({ databaseUrl }, t) => {
  const { db, request, admin, memberId } = await fixture(t, databaseUrl)
  const owner = { username: 'data_analyst', displayName: '报表专员' }
  await db.transaction(tx => tx.run('UPDATE users SET display_name=$2, username=$3 WHERE user_id=$1',
    [memberId, owner.displayName, owner.username]))
  await withAuditUser(memberId, () => seedAdminSkillInstallations(db, memberId))
  const plugins = new ManagedPluginRepository(db)
  const actor = { userId: memberId }
  const code = 'report-tools'
  await plugins.create(actor, { id: code, name: '同代号插件', summary: '插件' })
  await plugins.createVersion(actor, code, { commit: 'd'.repeat(40), packageVersion: '1.0', packageDigest: 'e'.repeat(64) })
  await plugins.install(actor, code, { source: 'mine', version: 1 })
  async function list(query = '') {
    const result = await request(path + '?' + encodeURI(query), admin)
    expect(result.status, result.body).toBe(200)
    return JSON.parse(result.body).data
  }

  const base = { owner, skillCode: 'report-tools', installedAt: '2026-12-01T02:00:00.123Z' }
  const mine = { ...base, id: '9007199254740993', scope: 'user', name: '报表工具', project: null,
    source: 'mine', sourceName: null, version: 2 }
  const external = { ...base, id: '9007199254740994', scope: 'project', name: '外部报表工具',
    project: { id: '9007199254740993', name: '设备巡检' }, source: 'repository', sourceName: '数据仓库', version: 3 }
  const both = { items: [external, mine], total: 2 }
  expect(await list()).toEqual(both)
  expect(await list('pageSize=1')).toEqual({ items: [external], total: 2 })
  expect(await list('pageSize=1&page=2')).toEqual({ items: [mine], total: 2 })
  expect(await list('pageSize=1&page=3')).toEqual({ items: [], total: 2 })
  for (const keyword of ['DATA_ANALYST', '报表专员', 'REPORT-TOOLS', '报表工具']) {
    expect(await list('keyword=' + keyword)).toEqual(both)
  }
  for (const query of ['scope=project', 'keyword=设备巡检', 'keyword=外部报表', 'source=repository']) {
    expect(await list(query)).toEqual({ items: [external], total: 1 })
  }
  expect(await list('scope=user&source=mine')).toEqual({ items: [mine], total: 1 })
  for (const query of ['scope=user&source=repository', 'source=market', 'keyword=同代号插件', 'keyword=新', 'keyword=%', 'keyword=private']) {
    expect(await list(query)).toEqual({ items: [], total: 0 })
  }
  await db.transaction(tx => tx.run('UPDATE projects SET removed_at=now() WHERE id=9007199254740993'))
  expect(await list()).toEqual({ items: [mine], total: 1 })
})

test.for(engines)('attributes market installations to the installer independently of the author ($engine)', async ({ databaseUrl }, t) => {
  const { db, request, admin, adminId, memberId } = await fixture(t, databaseUrl)
  await withAuditUser(memberId, () => seedAdminSkillInstallations(db, memberId))
  const commit = 'f'.repeat(40)
  const installedAt = new Date('2026-11-30T06:00:00.000Z')
  await withAuditUser(memberId, () => db.transaction(tx => tx.run(`INSERT INTO managed_package_releases
    (package_kind, package_id, request_id, version_number, market_commit, category_id, category, category_key, published_at)
    VALUES ('skill', 123, 'release', 2, $1, 'office', '办公', '办公', now())`, [commit])))
  await withAuditUser(adminId, () => db.transaction(async tx => {
    await tx.run("UPDATE users SET display_name='管理员', username='manager' WHERE user_id=$1", [adminId])
    await tx.run(`INSERT INTO managed_package_installations
      (package_kind, id, scope_type, user_id, package_id, package_code, version_number, source, source_commit, installed_at, release_request_id)
      VALUES ('skill', 9007199254740995, 'user', $1, 123, 'report-tools', 2, 'market', $2, $3, 'release')`, [adminId, commit, installedAt])
  }))
  const official = { id: '9007199254740995', owner: { displayName: '管理员', username: 'manager' },
    installedAt: installedAt.toISOString(), source: 'market', sourceName: null, scope: 'user', project: null,
    skillCode: 'report-tools', name: '报表工具', version: 2 }
  const first = await request(path + '?source=market', admin)
  expect(JSON.parse(first.body).data).toEqual({ items: [official], total: 1 })
  const last = await request(path + '?page=3&pageSize=1', admin)
  expect(JSON.parse(last.body).data).toEqual({ items: [official], total: 3 })
})

const systemCases = engines.flatMap(config => ['skills', 'plugins'].map(kind => ({ ...config, kind })))
test.for(systemCases)('system $kind admin endpoints validate sessions and parameters ($engine)', async ({ databaseUrl, kind }, t) => {
  const { request, admin, member } = await fixture(t, databaseUrl)
  const root = '/admin/' + kind + '/system'
  for (const method of ['GET', 'DELETE', 'PUT']) {
    expect((await request(root, member, method)).status).toBe(403)
  }
  expect((await request(root + '/files?itemId=3', member)).status).toBe(403)
  const headers = { ...admin, 'Content-Type': 'application/json' }
  const candidate = { itemId: '45', title: '示例', summary: '说明', sourceType: 'repository', sourceCode: 'demo',
    sourceName: 'Demo', commit: 'f'.repeat(40), version: 1,
    ...(kind === 'plugins' && { packageVersion: '1.2.3', packageDigest: 'b'.repeat(64), pluginSkills: [] }) }
  const put = { skillCode: 'demo', candidate, expectedRevision: null }
  expect((await request(root, headers, 'PUT', { ...put, userId: 'member' })).status).toBe(400)
  expect((await request(root, headers, 'PUT', put)).status).toBe(409)
  expect((await request(root, headers, 'DELETE', { skillCode: 'demo', expectedRevision: null })).status).toBe(400)
  expect((await request(root, headers, 'DELETE', { skillCode: 'demo', expectedRevision: randomUUID() })).status).toBe(409)
  expect((await request(root + '?itemIds=45', admin)).status).toBe(200)
  expect((await request(root + '/files?revision=' + randomUUID(), admin)).status).toBe(409)
  expect((await request(root + '/files', headers, 'DELETE', {})).status).toBe(404)
  for (const query of ['?view=user', '?status=x', '?itemIds=1,x', '?itemIds=1&page=1', '?keyword=a&keyword=b',
    '?scope=user', '?pageSize=101', '/files?revision=x', '/files?itemId=3']) {
    expect((await request(root + query, admin)).status, query).toBe(400)
  }
  expect(await request(root, admin)).toMatchObject({
    status: 200, body: JSON.stringify({ success: true, data: { items: [], total: 0 } }),
  })
})

test.for(engines)('plugin installation audit is admin-only and uses the installed manifest and inventory ($engine)', async ({ databaseUrl }, t) => {
  const { db, request, admin, memberId, member } = await fixture(t, databaseUrl)
  const route = '/admin/plugins/installations'
  const actor = { userId: memberId }
  const code = 'report-tools'
  const plugins = new ManagedPluginRepository(db)
  const owner = { username: 'report_tester', displayName: '插件测试员' }
  await withAuditUser(memberId, () => seedAdminSkillInstallations(db, memberId))
  await db.transaction(tx => tx.run('UPDATE users SET display_name=$2, username=$3 WHERE user_id=$1',
    [memberId, owner.displayName, owner.username]))
  await plugins.create(actor, { id: code, name: '作者插件', summary: 'private' })
  await plugins.createVersion(actor, code, { commit: 'd'.repeat(40), packageVersion: '1.0', packageDigest: 'e'.repeat(64),
    pluginSkills: [{ id: 'private', path: 'skills/private/SKILL.md' }] })
  await plugins.install(actor, code, { source: 'mine', version: 1 })
  await plugins.createVersion(actor, code, { commit: 'c'.repeat(40), packageVersion: '2.0', packageDigest: 'f'.repeat(64) })
  await withAuditUser(memberId, () => db.transaction(async tx => {
    await tx.run(`INSERT INTO market_sources (source_code, kind, name, git_provider, repo_url, default_branch, enabled)
      VALUES ('plug', 'plugin', '外部插件库', 'github', 'https://github.com/example/plug', 'main', false)`)
    await tx.run(`INSERT INTO market_items (id, source_code, kind, plugin_code, title, summary, tags, repo_path, status, published_at)
      VALUES (512, 'plug', 'plugin', 'report-tools', '新名称', 'private', $1, 'tools', 'unlisted', now())`, [[]])
    await tx.run(`INSERT INTO managed_package_installations
      (package_kind, scope_type, project_id, repository_item_id, package_code, version_number,
       source, source_commit, installed_at, installation_metadata)
      VALUES ('plugin', 'project', 9007199254740993, 512, 'report-tools', 4, 'repository', $1, now(), $2::jsonb)`,
    ['a'.repeat(40), { sourceName: '外部插件库', title: '巡检插件', packageVersion: '3.0.0', pluginSkills: [], summary: 'private' }])
    await tx.run(`INSERT INTO managed_package_installations (package_kind, package_code, scope_type, source, installed_at)
      VALUES ('plugin', 'report-tools', 'system', 'system', now())`)
  }))
  expect((await request(route)).status).toBe(401)
  expect((await request(route, member)).status).toBe(403)
  expect((await request(route, admin, 'DELETE')).status).toBe(404)
  for (const query of ['scope=system', 'source=system', 'scope=user&scope=project', 'package_kind=skill', 'pageSize=101']) {
    expect((await request(route + '?' + query, admin)).status).toBe(400)
  }
  async function list(query = '') {
    const result = await request(route + '?' + encodeURI(query), admin)
    expect(result.status, result.body).toBe(200)
    expect(result.body).not.toContain('private')
    return adminSkillInstallationsSchema.parse(JSON.parse(result.body).data)
  }
  const base = { owner, skillCode: code, id: expect.any(String), installedAt: expect.any(String) }
  const mine = { ...base, scope: 'user', name: '作者插件', project: null, source: 'mine', sourceName: null,
    version: 1, packageVersion: '1.0', skillCount: 1 }
  const external = { ...base, scope: 'project', name: '巡检插件', project: { id: '9007199254740993', name: '设备巡检' },
    source: 'repository', sourceName: '外部插件库', version: 4, packageVersion: '3.0.0', skillCount: 0 }
  for (const keyword of ['', '插件测试员', 'REPORT_TEster', 'report-tools']) {
    expect(await list('keyword=' + keyword)).toEqual({ total: 2, items: expect.arrayContaining([mine, external]) })
  }
  for (const query of ['scope=project', 'source=repository', 'keyword=巡检插件', 'keyword=设备巡检']) {
    expect(await list(query)).toEqual({ items: [external], total: 1 })
  }
  expect(await list('scope=user&source=mine')).toEqual({ items: [mine], total: 1 })
  expect(await list('page=3&pageSize=1')).toEqual({ items: [], total: 2 })
  expect(await list('keyword=报表工具')).toEqual({ items: [], total: 0 })
})
