import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isBuiltin } from 'node:module'
import { expect, test, vi, type TestContext } from 'vitest'
import { createMarketItemSchema, createMarketSourceSchema, type SystemSkillCandidate } from '@agent-server/protocol'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { installedSkillKey, ManagedSkillGit, type GitSkillFiles } from '../src/modules/managed-skills/git-repository.js'
import { systemSkillPath } from '../src/modules/managed-skills/install-paths.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { sourceHash } from '../src/modules/managed-skills/skill-source-digest.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { currentSkillToken } from '../src/modules/managed-skills/resource-changes.js'
import { cardReferences } from '../src/adapters/persistence/market-card-references.js'
import { publishInternalVersion } from './synced-skill-fixture.js'

const actor = { userId: 'manager' }
const member = { userId: 'reader' }
const skillCode = 'report'
const files: GitSkillFiles = { directories: [], files: [{ path: 'SKILL.md',
  content: Buffer.from('---\nname: report\ndescription: Report\n---\nGenerate report').toString('base64') }] }
const query = { view: 'installed' as const, keyword: '', status: 'all' as const, page: 1, pageSize: 10 }
const check = async () => {}

test('system paths use the source code and validate every directory segment', () => {
  expect(systemSkillPath('team-x', 'report', 1)).toBe('_system/team-x/report/v1')
  expect(installedSkillKey(systemSkillPath('team-x', '../report', 1))).toBeNull()
  for (const source of ['12', '../a', 'A', 'team/x', '', 'team--x']) {
    expect(() => systemSkillPath(source, 'report', 1)).toThrow()
  }
  expect(installedSkillKey('_system/12/report/v1')).toBeNull()
  expect(installedSkillKey('_system/team-x/report/v1')).toBeNull()
  expect(() => installedSkillKey('_system/12/../v1')).toThrow()
  expect(() => systemSkillPath('team-x', 'report', 0)).toThrow()
})

async function fixture(t: TestContext, databaseUrl?: string, official?: ManagedSkillGit) {
  const db = await openDatabase({ databaseUrl })
  t.onTestFinished(() => db.close())
  const read = vi.fn(async (_branch: string, _path: string, commit?: string) => ({ ...files, commit: commit! }))
  const ensureInstalled = vi.fn(async (_path: string) => {})
  const local = { read, ensureInstalled, removeInstalled: vi.fn() }
  const sync = new SkillInstallSync(db, official ?? local, 'skill', local)
  const store = new Store(db, sync, async () => skillCode)
  await store.ensureLocalActor(actor)
  await store.ensureLocalActor(member)
  await db.transaction(tx => tx.run("UPDATE users SET platform_role='admin' WHERE user_id=$1", [actor.userId]))
  const api = store.systemSkills
  async function publish(sourceCode: string, version: number, itemId?: string) {
    if (!itemId) {
      await store.market.createSource(actor, createMarketSourceSchema.parse({ kind: 'skill', sourceCode,
        name: sourceCode, enabled: true, gitProvider: 'github', repoUrl: 'https://github.com/example/' + sourceCode, defaultBranch: 'main' }))
      const card = await store.market.createItem(actor, createMarketItemSchema.parse({ kind: 'skill', sourceCode,
        title: '报表', summary: '说明', status: 'published', repoPath: 'demo' }))
      itemId = card.id
    }
    const id = itemId
    await db.transaction(async tx => {
      await publishInternalVersion(tx, id, String(version).repeat(40), version)
      await tx.run('UPDATE market_items SET content_hash=$2 WHERE id=CAST($1 AS BIGINT)', [id, sourceHash(files)])
    })
    return (await api.list(actor, { ...query, view: 'market', sourceCode })).items[0]!.candidate!
  }
  const current = async () => (await api.list(actor, query)).items[0]?.installed
  const put = (candidate: SystemSkillCandidate, expectedRevision: string | null = null) =>
    api.put(actor, { skillCode, candidate, expectedRevision }, check)
  return { api, db, ensureInstalled, store, publish, put, current, read, removeInstalled: local.removeInstalled, sync }
}

const engines = isBuiltin('node:sqlite') ? [undefined, 'sqlite::memory:'] : [undefined]
test.for(engines)('system pins survive failed upgrades, unlisting, and stale replacements (%s)', async (databaseUrl, t) => {
  const { api, db, store, publish, put, current, ensureInstalled } = await fixture(t, databaseUrl)
  const first = await publish('reports', 1)
  await expect(api.put(member, { skillCode, candidate: first, expectedRevision: null }, check)).rejects.toMatchObject({ status: 403 })
  await expect(put({ ...first, commit: 'd'.repeat(40) })).rejects.toMatchObject({ status: 409 })
  expect(await api.files(actor, { itemId: first.itemId, commit: first.commit })).toMatchObject(files)
  await put(first)
  expect(ensureInstalled.mock.calls[0]![0]).toBe('_system/reports/report/v1')
  const [stored] = await db.transaction(tx => tx.rows(
    "SELECT installation_metadata FROM managed_package_installations WHERE package_kind='skill' AND scope_type='system'"))
  expect(stored).toMatchObject({ installation_metadata: { pathLayout: 'source', itemId: first.itemId, sourceCode: 'reports' } })
  const initial = (await current())!
  expect(initial).toMatchObject(first)
  expect(initial).not.toHaveProperty('pathLayout')
  expect(await api.files(actor, { revision: initial.revision })).toMatchObject(files)
  await expect(put(first)).rejects.toMatchObject({ status: 409 })
  expect(await store.listSystemSkillInstallations(member)).toMatchObject([{ skill: { id: skillCode, name: first.title } }])
  const second = await publish('reports', 2, first.itemId)
  ensureInstalled.mockRejectedValueOnce(new Error('unavailable'))
  await expect(put(second, initial.revision)).rejects.toMatchObject({ status: 503 })
  expect(await current()).toEqual(initial)
  await put(second, initial.revision)
  const upgraded = (await current())!
  expect(upgraded).toMatchObject(second)
  const other = await publish('others', 1)
  await expect(put(other, initial.revision)).rejects.toMatchObject({ status: 409 })
  await put(other, upgraded.revision)
  expect(ensureInstalled.mock.calls.at(-1)![0]).toBe('_system/others/report/v1')
  const replaced = (await current())!
  await db.transaction(tx => tx.run("UPDATE market_items SET status='unlisted' WHERE id=CAST($1 AS BIGINT)", [other.itemId]))
  expect(await current()).toEqual(replaced)
  expect(await new ManagedSkillRepository(db).systemChatSkillSources(member)).toMatchObject([{ reference: { repositoryItemId: other.itemId } }])
  await expect(api.remove(actor, { skillCode, expectedRevision: upgraded.revision })).rejects.toMatchObject({ status: 409 })
  await api.remove(actor, { skillCode, expectedRevision: replaced.revision })
  expect(await current()).toBeUndefined()
  await expect(api.files(actor, { revision: replaced.revision })).rejects.toMatchObject({ status: 409 })
})

test.for(engines)('system changes persist a shared marker while uninstall removes only the active record (%s)', async (url, t) => {
  const { db, store, api, current, put, publish } = await fixture(t, url)
  const candidate = await publish('reports', 1)
  const token = () => db.transaction(tx => currentSkillToken(tx, '_system'))
  const stored = () => db.transaction(tx => tx.rows(
    "SELECT id FROM managed_package_installations WHERE package_kind='skill' AND scope_type='system'"))
  const card = { id: candidate.itemId, source_code: 'reports', skill_code: skillCode, plugin_code: null, status: 'unlisted' as const }
  const refs = () => db.transaction(async tx => (await cardReferences(tx, [card], 'delete'))(card))
  expect(await token()).toBeNull()
  await put(candidate)
  expect(await stored()).toHaveLength(1)
  const active = await token()
  const revision = (await current())!.revision
  expect(await refs()).toEqual({ installationCount: 1, blocker: 'installed' })
  await api.remove(actor, { skillCode, expectedRevision: revision })
  expect(await stored()).toEqual([])
  const tokenAfter = await token()
  expect(tokenAfter).toMatch(/^[a-f0-9-]{36}$/)
  expect(tokenAfter).not.toBe(active)
  expect(await db.transaction(tx => tx.rows('SELECT user_id, owner_user_id, resource_type, change_token FROM user_resource_changes')))
    .toEqual([{ user_id: '_system', owner_user_id: null, resource_type: 'skill', change_token: tokenAfter }])
  expect(await refs()).toEqual({ installationCount: 0, blocker: null })
  expect(await current()).toBeUndefined()
  expect(await api.list(actor, { ...query, itemIds: [candidate.itemId] })).toMatchObject({ items: [{ installed: null }] })
  expect(await store.listSystemSkillInstallations(member)).toEqual([])
  expect(await new ManagedSkillRepository(db).effectiveInstallations(member)).toEqual({ items: [] })
  await expect(api.files(actor, { revision })).rejects.toMatchObject({ status: 409 })
  await expect(api.remove(actor, { skillCode, expectedRevision: revision })).rejects.toMatchObject({ status: 409 })
  expect(await token()).toBe(tokenAfter)
  await put(candidate)
  expect(await stored()).toHaveLength(1)
  expect((await current())!.revision).not.toBe(revision)
  expect(await token()).not.toBe(tokenAfter)
})

test('a change while Git is writing cannot publish a stale installation', async t => {
  const { db, publish, put, current, ensureInstalled, removeInstalled } = await fixture(t)
  const first = await publish('reports', 1)
  ensureInstalled.mockImplementationOnce(async () => {
    await db.transaction(tx => tx.run("UPDATE market_sources SET enabled=FALSE WHERE source_code='reports'"))
  })
  await expect(put(first)).rejects.toMatchObject({ status: 409 })
  expect(await current()).toBeUndefined()
  expect(removeInstalled).toHaveBeenCalledWith('_system/reports/report/v1')
  expect(await db.transaction(tx => currentSkillToken(tx, '_system'))).toBeNull()
})

test('pending system cleanup blocks reuse until retry, without changing the marker twice', async t => {
  const { db, publish, put, current, api, removeInstalled, sync } = await fixture(t)
  const first = await publish('reports', 1)
  await put(first)
  removeInstalled.mockRejectedValueOnce(new Error('network unavailable'))
  await api.remove(actor, { skillCode, expectedRevision: (await current())!.revision })
  const token = await db.transaction(tx => currentSkillToken(tx, '_system'))
  await expect(put(first)).rejects.toMatchObject({ code: 'SYSTEM_SKILL_CLEANUP_PENDING' })
  await db.transaction(tx => tx.run(
    "UPDATE package_install_git_operations SET next_attempt_at=now() WHERE package_kind='skill' AND scope_type='system'"))
  expect(await sync.recover()).toEqual({ processed: 1, failed: 0 })
  expect(await db.transaction(tx => currentSkillToken(tx, '_system'))).toBe(token)
  await put(first)
  expect(await current()).toMatchObject(first)
})

test('uninstalling an intervening installation supersedes a slow first install, including retries', async t => {
  const { api, publish, put, current, ensureInstalled, store } = await fixture(t)
  const first = await publish('reports', 1)
  const second = await publish('other', 1)
  for (let attempt = 0; attempt < 2; attempt++) {
    ensureInstalled.mockImplementationOnce(async () => {
      await put(second)
      await api.remove(actor, { skillCode, expectedRevision: (await current())!.revision })
    })
    await expect(put(first)).rejects.toMatchObject({ status: 409 })
    expect(await store.listSystemSkillInstallations(member)).toEqual([])
  }
  await put(first)
  expect(await current()).toMatchObject(first)
})

test('display-only metadata can be replaced and a revoked file preview cannot finish', async t => {
  const { db, api, publish, put, current, read } = await fixture(t)
  const first = await publish('reports', 1)
  await db.transaction(tx => tx.run(`INSERT INTO managed_package_installations
    (package_kind, package_code, scope_type, source, installed_at, installation_metadata)
    VALUES ('skill', $1,'system','system',now(),$2::jsonb)`, [skillCode, JSON.stringify({ title: '历史展示' })]))
  await put(first)
  const pin = (await current())!
  read.mockImplementationOnce(async () => {
    await api.remove(actor, { skillCode, expectedRevision: pin.revision })
    return { ...files, commit: first.commit }
  })
  await expect(api.files(actor, { revision: pin.revision })).rejects.toMatchObject({ status: 409 })
})

test('tampered source files and a role revoked during projection cannot replace the active pin', async t => {
  const { db, publish, put, current, ensureInstalled, read } = await fixture(t)
  const first = await publish('reports', 1)
  await put(first)
  const initial = (await current())!
  const second = await publish('reports', 2, first.itemId)
  read.mockResolvedValueOnce({ ...files, commit: second.commit, directories: ['extra'] })
  await expect(put(second, initial.revision)).rejects.toMatchObject({ code: 'SKILL_SOURCE_INVALID' })
  expect(ensureInstalled).toHaveBeenCalledTimes(1)
  ensureInstalled.mockImplementationOnce(async () => {
    await db.transaction(tx => tx.run("UPDATE users SET platform_role='member' WHERE user_id=$1", [actor.userId]))
  })
  await expect(put(second, initial.revision)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const reader = new ManagedSkillRepository(db)
  expect(await reader.systemChatSkillSources(member)).toMatchObject([{ reference: { version: 1 } }])
})

test('a recreated card can reuse a retired source version without confusing its identity or overwriting an active pin', async t => {
  const root = await mkdtemp(join(tmpdir(), 'system-path-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const remote = join(root, 'official.git')
  execFileSync('git', ['init', '--bare', '--quiet', '--template=', remote])
  const git = new ManagedSkillGit({ remote, workspaceRoot: join(root, 'workspace') })
  const { db, store, api, put, publish, current, read } = await fixture(t, undefined, git)
  const first = await publish('reports', 1)
  await put(first)
  const installed = (await current())!
  const path = '_system/reports/report/v1'
  const show = () => execFileSync('git', ['--git-dir', remote, 'show', 'installed/shared:' + path + '/SKILL.md'], { encoding: 'utf8', stdio: 'pipe' })
  expect(show()).toContain('Generate report')
  // Simulate a stale reference to the first card even after the catalog has been rebuilt.
  await db.transaction(tx => tx.run('DELETE FROM market_items WHERE id=CAST($1 AS BIGINT)', [first.itemId]))
  const card = await store.market.createItem(actor, createMarketItemSchema.parse({ kind: 'skill', sourceCode: 'reports',
    title: '新报表', summary: '说明', status: 'published', repoPath: 'demo' }))
  expect(card.id).not.toBe(first.itemId)
  const next = { directories: [], files: [{ path: 'SKILL.md',
    content: Buffer.from('---\nname: report\ndescription: New report\n---\nNew version').toString('base64') }] }
  const commit = 'c'.repeat(40)
  await db.transaction(async tx => {
    await publishInternalVersion(tx, card.id, commit, 1)
    await tx.run('UPDATE market_items SET content_hash=$2 WHERE id=CAST($1 AS BIGINT)', [card.id, sourceHash(next)])
  })
  const candidate = (await api.list(actor, { ...query, view: 'market' })).items[0]!.candidate!
  read.mockResolvedValue({ ...next, commit })
  await expect(put(candidate, installed.revision)).rejects.toMatchObject({ status: 409, code: 'SYSTEM_SKILL_PATH_IN_USE' })
  expect(show()).toContain('Generate report')
  await api.remove(actor, { skillCode, expectedRevision: installed.revision })
  expect(() => show()).toThrow()
  await put(candidate)
  expect(show()).toContain('New version')
  expect(await current()).toMatchObject({ itemId: card.id, sourceCode: 'reports', version: 1 })
  expect(await new ManagedSkillRepository(db).systemChatSkillSources(member)).toMatchObject([
    { systemPath: path, reference: { repositoryItemId: card.id, sourceCommit: commit } },
  ])
})
