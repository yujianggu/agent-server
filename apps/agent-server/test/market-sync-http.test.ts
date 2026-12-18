import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { unzipSync } from 'fflate'
import { expect, test, vi, type TestContext } from 'vitest'
import { marketItemSchema, marketExclusionsSchema, marketSyncRecordSchema, marketSyncTasksSchema, marketSyncTaskSchema,
  repositorySkillInstallationSchema, repositorySkillInstallationsSchema, repositorySkillSourcesSchema } from '@agent-server/protocol'
import { createDatabaseAccounts } from '../src/adapters/persistence/auth-accounts.js'
import { createDatabaseSessionAuth } from '../src/adapters/persistence/auth-sessions.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import type { LoadMarketSkillCode } from '../src/adapters/persistence/market.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { sourceHash } from '../src/modules/managed-skills/skill-source-digest.js'
import type { RepositoryDiscovery } from '../src/modules/marketplace/source-sync-plan.js'
import { createAgentServer } from '../src/server.js'
import { createManagedAuth } from '../src/transport/http/auth.js'
import { sessionCookie } from '../src/transport/http/auth-boundary.js'

const source = '/admin/market/sources/upstream'
const tasks = source + '/sync-tasks'
const exclusions = source + '/exclusions'
const publicOrigin = 'https://agent.example'
const markdown = (version: number) => '---\nname: pdf\ndescription: PDF tools\n---\n# Revision ' + version + '\n'

function discovery(version: number): RepositoryDiscovery {
  const content = markdown(version)
  const commit = createHash('sha1').update(content).digest('hex')
  const files = { commit, directories: [], files: [{ path: 'SKILL.md', content: Buffer.from(content).toString('base64') }] }
  return { commit, entries: [{
    skillCode: 'pdf', title: 'PDF ' + version, summary: 'PDF tools', authorName: 'Team', repoPath: 'skills/pdf',
    upstreamVersion: 'v' + version, contentHash: sourceHash(files), files,
  }] }
}

async function data(response: Response) {
  const result = await response.json() as { success: boolean; data: unknown }
  expect(response.ok, JSON.stringify(result)).toBe(true)
  expect(result.success).toBe(true)
  return result.data
}

async function unlistSkill(admin: Awaited<ReturnType<typeof fixture>>['admin'], id: string) {
  const path = '/admin/skills/items/' + id
  const { sourceCode, skillCode, title, status, repoPath, repoPathType, repoRefType, repoRef, version } =
    marketItemSchema.parse(await data(await admin(path)))
  const expected = { sourceCode, skillCode, title, status, repoPath, repoPathType, repoRefType, repoRef, expectedVersion: version }
  await data(await admin(path, 'PATCH', { status: 'unlisted', expected }))
}

async function fixture(t: TestContext, loadCode?: LoadMarketSkillCode) {
  const root = await mkdtemp(join(tmpdir(), 'market-sync-http-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const remote = join(root, 'market')
  execFileSync('git', ['init', '--quiet', '--template=', '--initial-branch=unused', remote])
  const git = new ManagedSkillGit({ remote, workspaceRoot: join(root, 'workspace') })
  const db = await openDatabase({})
  const discover = vi.fn(async (_source: unknown, _root: string, _pinned?: string, baseline?: string): Promise<RepositoryDiscovery> =>
    baseline === discovery(1).commit ? { commit: baseline, entries: [], unchanged: true } : discovery(1))
  const store = new Store(db, new SkillInstallSync(db, git), loadCode, { git: async () => git, discover })
  const sessions = createDatabaseSessionAuth(db)
  const accounts = createDatabaseAccounts(db)
  const managedAuth = createManagedAuth({ accounts, sessions, publicOrigin })
  const app = createAgentServer({ store, managedAuth, provider: new MockProvider() })
  t.onTestFinished(() => app.close())
  const origin = await app.start(0)
  const network = vi.fn<typeof fetch>().mockRejectedValue(new Error('Unexpected upstream request'))
  vi.stubGlobal('fetch', network)
  t.onTestFinished(() => { vi.unstubAllGlobals() })

  function send(path: string, headers: Record<string, string>, method = 'GET', body?: object) {
    const json = body === undefined ? undefined : JSON.stringify(body)
    return new Promise<Response>((resolve, reject) => {
      const req = httpRequest(origin + '/api/v1' + path, {
        method, headers: { ...headers, Host: 'agent.example', Origin: publicOrigin,
          ...(json && { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(json)) }) },
      }, response => {
        const stream = Readable.toWeb(response) as ReadableStream<Uint8Array>
        resolve(new Response(stream, { status: response.statusCode, headers: new Headers(response.headers as Record<string, string>) }))
      })
      req.on('error', reject)
      req.end(json)
    })
  }
  async function client(userId: string) {
    await store.ensureLocalActor({ userId })
    await db.transaction(tx => tx.run('UPDATE users SET username = $1 WHERE user_id = $1', [userId]))
    if (userId === 'manager') await accounts.setPlatformRole(userId, 'admin')
    const user = await accounts.activeUser(userId)
    const session = await sessions.issue(userId, user!.authVersion)
    const Cookie = sessionCookie + '=' + session.credential
    const { context } = await data(await send('/auth/session', { Cookie })) as { context: string }
    return (path: string, method?: string, body?: object) => send(path, { Cookie, 'X-Agent-Session-Context': context }, method, body)
  }
  const admin = await client('manager')
  const member = await client('reader')
  await data(await admin('/admin/market/sources', 'POST', { kind: 'skill', sourceType: 'repository', sourceCode: 'upstream',
    name: 'Upstream', gitProvider: 'github', repoUrl: 'https://github.com/demo/skills', defaultBranch: 'main', skillsRoot: 'skills' }))
  async function run(retryId?: string, body = {}) {
    const path = retryId ? tasks + '/' + retryId + '/retry' : tasks
    const task = marketSyncTaskSchema.parse(await data(await admin(path, 'POST', body)))
    await store.market.sourceSync.process(task.id)
    const record = async () => marketSyncRecordSchema.parse(await data(await admin(tasks + '/' + task.id)))
    await expect.poll(async () => (await record()).task.status, { timeout: 10_000 }).not.toMatch(/^(pending|running)$/)
    return record()
  }
  return { admin, member, run, discover, network, anonymous: (path: string) => send(path, {}) }
}

async function expectZip(response: Response, version: number) {
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('application/zip')
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()))
  const entry = Object.keys(files).find(path => path === 'SKILL.md' || path.endsWith('/SKILL.md'))
  expect(entry).toBeDefined()
  expect(Buffer.from(files[entry!]!).toString('utf8')).toBe(markdown(version))
}

test('source sync history and exclusion changes are restricted to platform admins', { timeout: 30_000 }, async t => {
  const { admin, member, anonymous, run, network } = await fixture(t)
  const excluded = { skillCode: 'pdf', reason: 'Paused' }
  expect((await anonymous(tasks)).status).toBe(401)
  expect((await member(tasks, 'POST', {})).status).toBe(403)
  expect((await member(tasks)).status).toBe(403)
  expect((await member(exclusions, 'POST', excluded)).status).toBe(403)
  expect((await member(exclusions)).status).toBe(403)
  await data(await admin(exclusions, 'POST', excluded))
  expect(marketExclusionsSchema.parse(await data(await admin(exclusions))).items).toEqual([excluded])
  const skipped = await run()
  expect(skipped.task).toMatchObject({ skippedCount: 1, operatorUsername: 'manager', internalBranch: 'external/upstream' })
  expect((await member(tasks + '/' + skipped.task.id)).status).toBe(403)
  expect((await member(exclusions + '/pdf', 'DELETE')).status).toBe(403)
  await data(await admin(exclusions + '/pdf', 'DELETE'))
  expect(marketExclusionsSchema.parse(await data(await admin(exclusions))).items).toEqual([])
  const created = await run()
  expect(created.task).toMatchObject({ createdCount: 1, status: 'success' })
  const history = marketSyncTasksSchema.parse(await data(await admin(tasks + '?page=1&limit=1&operator=manager')))
  expect(history.total).toBe(2)
  expect(history.items.map(task => task.id)).toEqual([created.task.id])
  expect((await member(tasks, 'POST', { force: true })).status).toBe(403)
  expect((await admin(tasks, 'POST', { force: 'true' })).status).toBe(400)
  expect((await admin(tasks, 'POST', { force: true, other: 1 })).status).toBe(400)
  const forced = await run(undefined, { force: true })
  expect(forced.task).toMatchObject({ force: true, status: 'success', unchangedCount: 1 })
  expect(forced.task).not.toHaveProperty('configSnapshot')
  const checked = await run()
  expect(checked).toMatchObject({ task: { force: false, noChanges: true, status: 'success', afterCommit: forced.task.afterCommit }, details: [] })
  const recent = marketSyncTasksSchema.parse(await data(await admin(tasks + '?page=1&limit=2&status=success')))
  expect(recent.items).toMatchObject([{ id: checked.task.id, noChanges: true }, { id: forced.task.id, force: true }])
  expect(network).not.toHaveBeenCalled()
})

test('a failed scan is safe to display and only admins can retry it as a separate task', { timeout: 30_000 }, async t => {
  const { admin, member, run, discover } = await fixture(t)
  discover.mockRejectedValueOnce(new Error('private upstream failure details'))
  const failed = await run()
  expect(failed.task.status).toBe('failed')
  expect(JSON.stringify(failed)).not.toContain('private upstream failure details')
  const prior = tasks + '/' + failed.task.id
  expect((await admin(prior + '/retry', 'POST', { force: true })).status).toBe(400)
  expect((await member(prior + '/retry', 'POST', {})).status).toBe(403)
  const retry = await run(failed.task.id)
  expect(retry.task).toMatchObject({ triggerType: 'retry', parentTaskId: failed.task.id, status: 'success' })
  expect(retry.task.id).not.toBe(failed.task.id)
  expect(marketSyncRecordSchema.parse(await data(await admin(prior))).task).toEqual(failed.task)
})

test('disabled repositories sync privately and only platform admins can preview matching current revisions', { timeout: 30_000 }, async t => {
  const { admin, member, anonymous, run, discover } = await fixture(t)
  const stats = async () => (await data(await admin('/admin/market/sources')) as { sources: unknown[] }).sources
  expect(await stats()).toMatchObject([{ enabled: false, skillCount: 0, publishedCount: 0, deletionBlocker: null }])
  const created = await run()
  expect(created.task).toMatchObject({ status: 'success', createdCount: 1 })
  const id = created.details[0]!.marketItemId!
  const item = '/market/items/' + id
  const preview = source + '/items/' + id + '/sources'
  const current = preview + '?version=1'
  expect(await stats()).toMatchObject([{ enabled: false, skillCount: 1, publishedCount: 1, deletionBlocker: 'cards' }])
  expect((await anonymous(current)).status).toBe(401)
  expect((await member(current)).status).toBe(403)
  expect((await admin(current.replace('upstream', 'other'))).status).toBe(404)
  for (const query of ['', '?version=0', '?version=1&version=1']) expect((await admin(preview + query)).status).toBe(400)
  expect((await admin(preview + '?version=2')).status).toBe(409)
  const files = repositorySkillSourcesSchema.parse(await data(await admin(current)))
  expect(files.commit).toBe(created.task.afterCommit)
  expect((await member(item)).status).toBe(404)
  expect((await admin(item + '/sources?version=1')).status).toBe(404)
  expect((await member(item + '/download?version=1')).status).toBe(404)
  expect((await member(item + '/installation', 'PUT')).status).toBe(404)
  await data(await admin(source, 'PATCH', { enabled: true }))
  expect(await data(await member(item + '/sources?version=1'))).toEqual(files)
  expect(discover).toHaveBeenCalledTimes(1)
  await unlistSkill(admin, id)
  expect(await stats()).toMatchObject([{ enabled: true, skillCount: 1, publishedCount: 0, deletionBlocker: 'cards' }])
  expect((await member(item + '/sources?version=1')).status).toBe(404)
  expect(await data(await admin(current))).toEqual(files)
})

test('market downloads follow the published version while installed files stay pinned across sync and withdrawal', { timeout: 30_000 }, async t => {
  const { admin, member, anonymous, run, discover, network } = await fixture(t)
  const created = await run()
  expect(created.task).toMatchObject({ status: 'success', createdCount: 1 })
  const id = created.details[0]!.marketItemId!
  const item = '/market/items/' + id
  const install = item + '/installation'
  expect((await anonymous(item + '/download?version=1')).status).toBe(401)
  const files = async (path: string) => repositorySkillSourcesSchema.parse(await data(await member(path)))
  await data(await admin(source, 'PATCH', { enabled: true }))
  const first = await files(item + '/sources?version=1')
  expect(first.commit).toBe(created.task.afterCommit)
  expect(first.commit).not.toBe(discovery(1).commit)
  await expectZip(await member(item + '/download?version=1'), 1)
  const pin = repositorySkillInstallationSchema.parse(await data(await member(install, 'PUT')))
  expect(pin).toMatchObject({ itemId: id, version: 1, commit: first.commit })
  expect((await admin(install + '/download')).status).toBe(404)
  discover.mockResolvedValue(discovery(2))
  const updated = await run()
  expect(updated.details[0]).toMatchObject({ marketItemId: id, action: 'update', beforeVersion: 1, afterVersion: 2 })
  expect((await member(item + '/download?version=1')).status).toBe(409)
  expect((await member(item + '/sources?version=1')).status).toBe(409)
  const second = await files(item + '/sources?version=2')
  expect(second.commit).toBe(updated.task.afterCommit)
  expect(second.commit).not.toBe(first.commit)
  await expectZip(await member(item + '/download?version=2'), 2)
  expect(await data(await member(install, 'PUT'))).toMatchObject({ version: 1, commit: first.commit })
  expect(repositorySkillInstallationsSchema.parse(await data(await member('/market/skill-installations'))).items)
    .toMatchObject([{ version: 1, latestVersion: 2, commit: first.commit }])
  expect(await files(install + '/sources')).toEqual(first)
  await expectZip(await member(install + '/download'), 1)
  expect(await data(await member(install + '/refresh', 'POST'))).toMatchObject({ version: 2, commit: second.commit })
  await unlistSkill(admin, id)
  expect((await member(item + '/sources?version=2')).status).toBe(404)
  expect((await member(item + '/download?version=2')).status).toBe(404)
  expect((await member(install, 'PUT')).status).toBe(404)
  expect((await member(install + '/refresh', 'POST')).status).toBe(404)
  expect(await files(install + '/sources')).toEqual(second)
  await expectZip(await member(install + '/download'), 2)
  expect(network).not.toHaveBeenCalled()
})

async function cardAdmin(t: TestContext, kind: 'plugin' | 'skill') {
  const { admin } = await fixture(t, async (_, input) => createHash('sha256').update(input.repoPath).digest('hex'))
  const items = '/admin/' + kind + 's/items'
  const addSource = (sourceCode: string) => admin('/admin/market/sources', 'POST', {
    kind, sourceType: 'repository', sourceCode, name: sourceCode, gitProvider: 'github',
    repoUrl: 'https://github.com/team/catalog', defaultBranch: 'main',
  }).then(data)
  const create = (sourceCode: string, fields: object) =>
    admin(items, 'POST', { kind, sourceCode, title: 'Report', summary: 'Generate report.', ...fields })
  const patch = (card: { id: string; revision?: string }, fields: object) =>
    admin(items + '/' + card.id, 'PATCH', { ...fields, expectedRevision: card.revision })
  return { admin, items, addSource, create, patch }
}

async function conflict(response: Response, code: string) {
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({ error: { code } })
}

test.for(['plugin', 'skill'] as const)('a %s directory and its entry file reserve the same location in either order', { timeout: 30_000 }, async (kind, t) => {
  const { addSource, create, patch } = await cardAdmin(t, kind)
  const file = { repoPath: 'tool/' + (kind === 'plugin' ? '.codex-plugin/plugin.json' : 'SKILL.md'), repoPathType: 'file' }
  const directory = { repoPath: 'tool', repoPathType: 'directory', repoRefType: 'branch', repoRef: 'legacy' }
  for (const [code, first, second] of [['file', file, directory], ['directory', directory, file]] as const) {
    await addSource(code)
    await data(await create(code, first))
    await conflict(await create(code, second), 'MARKET_ITEM_CONFLICT')
    const other = marketItemSchema.parse(await data(await create(code, { repoPath: 'other' })))
    await conflict(await patch(other, second), 'MARKET_ITEM_CONFLICT')
  }
})

test.for(['plugin', 'skill'] as const)('only %s cards using the source branch invalidate their revision on a branch change', { timeout: 30_000 }, async (kind, t) => {
  const { admin, items, addSource, create, patch } = await cardAdmin(t, kind)
  await addSource('branch')
  const implicit = marketItemSchema.parse(await data(await create('branch', { repoPath: 'implicit' })))
  const explicit = marketItemSchema.parse(await data(await create('branch', { repoPath: 'explicit', repoRefType: 'tag', repoRef: 'v1' })))
  await data(await admin('/admin/market/sources/branch', 'PATCH', { defaultBranch: 'legacy' }))
  await conflict(await patch(implicit, { status: 'published' }), 'MARKET_ITEM_CHANGED')
  await conflict(await patch(implicit, { title: 'Changed' }), 'MARKET_ITEM_CHANGED')
  const latest = marketItemSchema.parse(await data(await admin(items + '/' + implicit.id)))
  expect(latest.revision).not.toBe(implicit.revision)
  expect(latest.browseUrl).toContain('legacy')
  await data(await patch(latest, { status: 'published' }))
  await data(await patch(explicit, { status: 'published' }))
})
