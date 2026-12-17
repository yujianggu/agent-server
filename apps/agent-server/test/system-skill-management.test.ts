import { isBuiltin } from 'node:module'
import { expect, test, vi, type TestContext } from 'vitest'
import { createMarketItemSchema, createMarketSourceSchema, type SystemSkillCandidate } from '@agent-server/protocol'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { installedSkillKey, type GitSkillFiles } from '../src/modules/managed-skills/git-repository.js'
import { systemSkillPath } from '../src/modules/managed-skills/install-paths.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { sourceHash } from '../src/modules/managed-skills/skill-source-digest.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { publishInternalVersion } from './synced-skill-fixture.js'

const actor = { userId: 'manager' }
const member = { userId: 'reader' }
const skillCode = 'report'
const files: GitSkillFiles = { directories: [], files: [{ path: 'SKILL.md',
  content: Buffer.from('---\nname: report\ndescription: Report\n---\nGenerate report').toString('base64') }] }
const query = { view: 'installed' as const, keyword: '', status: 'all' as const, page: 1, pageSize: 10 }
const check = async () => {}

test('system paths isolate card identities and never accept arbitrary segments', () => {
  expect(systemSkillPath('12', 'report', 1)).toBe('_system/12/report/v1')
  expect(installedSkillKey(systemSkillPath('12', '../report', 1))).toBeNull()
  expect(() => systemSkillPath('../a', 'report', 1)).toThrow()
  expect(() => installedSkillKey('_system/12/../v1')).toThrow()
  expect(() => systemSkillPath('12', 'report', 0)).toThrow()
})

async function fixture(t: TestContext, databaseUrl?: string) {
  const db = await openDatabase({ databaseUrl })
  t.onTestFinished(() => db.close())
  const read = vi.fn(async (_branch: string, _path: string, commit?: string) => ({ ...files, commit: commit! }))
  const ensureInstalled = vi.fn(async (_path: string) => {})
  const sync = new SkillInstallSync(db, { read, ensureInstalled, removeInstalled: vi.fn() })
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
  return { api, db, ensureInstalled, store, publish, put, current, read }
}

const engines = isBuiltin('node:sqlite') ? [undefined, 'sqlite::memory:'] : [undefined]
test.for(engines)('system pins survive failed upgrades, unlisting, and stale replacements (%s)', async (databaseUrl, t) => {
  const { api, db, store, publish, put, current, ensureInstalled } = await fixture(t, databaseUrl)
  const first = await publish('reports', 1)
  await expect(api.put(member, { skillCode, candidate: first, expectedRevision: null }, check)).rejects.toMatchObject({ status: 403 })
  await expect(put({ ...first, commit: 'd'.repeat(40) })).rejects.toMatchObject({ status: 409 })
  expect(await api.files(actor, { itemId: first.itemId, commit: first.commit })).toMatchObject(files)
  await put(first)
  expect(ensureInstalled.mock.calls[0]![0]).toBe(systemSkillPath(first.itemId, skillCode, 1))
  const initial = (await current())!
  expect(initial).toMatchObject(first)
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
  const replaced = (await current())!
  await db.transaction(tx => tx.run("UPDATE market_items SET status='unlisted' WHERE id=CAST($1 AS BIGINT)", [other.itemId]))
  expect(await current()).toEqual(replaced)
  expect(await new ManagedSkillRepository(db).effectiveChatSkills(member)).toMatchObject([{ repositoryItemId: other.itemId }])
  await expect(api.remove(actor, { skillCode, expectedRevision: upgraded.revision })).rejects.toMatchObject({ status: 409 })
  await api.remove(actor, { skillCode, expectedRevision: replaced.revision })
  expect(await current()).toBeUndefined()
  await expect(api.files(actor, { revision: replaced.revision })).rejects.toMatchObject({ status: 409 })
})

test('a change while Git is writing cannot publish a stale installation', async t => {
  const { db, publish, put, current, ensureInstalled } = await fixture(t)
  const first = await publish('reports', 1)
  ensureInstalled.mockImplementationOnce(async () => {
    await db.transaction(tx => tx.run("UPDATE market_sources SET enabled=FALSE WHERE source_code='reports'"))
  })
  await expect(put(first)).rejects.toMatchObject({ status: 409 })
  expect(await current()).toBeUndefined()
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
  await db.transaction(tx => tx.run(`INSERT INTO managed_skill_installations
    (skill_code, scope_type, source, installed_at, installation_metadata)
    VALUES ($1,'system','system',now(),$2::jsonb)`, [skillCode, JSON.stringify({ title: '历史展示' })]))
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
  expect(await reader.effectiveChatSkills(member)).toMatchObject([{ version: 1 }])
})
