import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { createMarketItemSchema, createMarketSourceSchema } from '@agent-server/protocol'
import { expect, test, vi, type TestContext } from 'vitest'
import { openDatabase, type Database } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MarketQueries } from '../src/adapters/persistence/market.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { ServiceError } from '../src/service-error.js'
import { insertOfficialMarketSources } from './official-market-fixture.js'
import { publishInternalVersion } from './synced-skill-fixture.js'

const owner = { userId: 'skill-owner' }
const version = { source: 'mine', version: 1 } as const
const commit = 'a'.repeat(40)
const code = 'summary'
const definition = { id: code, name: 'Summary', summary: 'Test skill' }

async function fixture(t: TestContext, databaseUrl?: string) {
  const db = await openDatabase({ databaseUrl })
  t.onTestFinished(() => db.close())
  const git = {
    read: async (_branch: string, _path: string, sha?: string) => ({
      commit: sha!, directories: [], files: [{ path: 'SKILL.md',
        content: Buffer.from('---\nname: summary\ndescription: Example\n---\nSummarize').toString('base64') }],
    }),
    ensureInstalled: vi.fn(async () => undefined), removeInstalled: vi.fn(async () => undefined),
  }
  const sync = new SkillInstallSync(db, git)
  const store = new Store(db, sync)
  await store.ensureLocalActor(owner)
  const repository = new ManagedSkillRepository(db)
  const { workId } = await repository.create(owner, definition)
  await repository.createVersion(owner, code, { commit })
  const location = { ownerUserId: owner.userId, skillKey: workId! }
  const token = async () => {
    const rows = await db.transaction(tx => tx.rows<{ user_id: string; resource_type: string; change_token: string }>(
      'SELECT user_id, resource_type, change_token FROM user_resource_changes'))
    if (!rows.length) return undefined
    expect(rows).toEqual([{ user_id: owner.userId, resource_type: 'skill', change_token: expect.any(String) }])
    return rows[0]!.change_token
  }
  const changed = async (previous?: string) => {
    const next = await token()
    expect(next).toBeTruthy()
    expect(next).not.toBe(previous)
    return next!
  }
  return { db, repository, git, sync, store, location, token, changed }
}

const engines = [undefined, ...(isBuiltin('node:sqlite') ? ['sqlite::memory:'] : [])]
test.for(engines)('installing a different version and uninstalling mark only effective writes (%s)', async (databaseUrl, t) => {
  const { repository, changed, token } = await fixture(t, databaseUrl)
  expect(await token()).toBeUndefined()
  await repository.install(owner, code, version)
  const first = await changed()
  await repository.install(owner, code, version)
  await repository.createVersion(owner, code, { commit: 'b'.repeat(40) })
  expect(await token()).toBe(first)
  await repository.install(owner, code, { ...version, version: 2 })
  const second = await changed(first)
  await repository.install(owner, code, { ...version, version: 2 })
  expect(await token()).toBe(second)
  await repository.install(owner, code, version)
  const restored = await changed(second)
  await repository.uninstall(owner, code)
  const removed = await changed(restored)
  await repository.uninstall(owner, code)
  expect(await token()).toBe(removed)
})

test('only a confirmed replacement changes the slot, and a market install marks its recipient', async t => {
  const { db, repository, store, changed, token } = await fixture(t)
  await insertOfficialMarketSources(db)
  await repository.install(owner, code, version)
  const first = await changed()
  await repository.publish(owner, code, { version: 1, categoryId: 'office', requestId: randomUUID(), commit })
  const target = { source: 'market', version: 1 } as const
  const conflict = await repository.install(owner, code, target).catch((error: unknown) => error)
  if (!(conflict instanceof ServiceError) || !conflict.details?.skillReplacement) throw new Error('Expected confirmation')
  expect(await token()).toBe(first)
  await repository.install(owner, code, { ...target, replacementToken: conflict.details.skillReplacement.replacementToken })
  const second = await changed(first)
  const member = { userId: 'other-user' }
  await store.ensureLocalActor(member)
  await repository.install(member, code, target)
  const tokens = await db.transaction(tx => tx.rows('SELECT user_id, change_token FROM user_resource_changes ORDER BY user_id'))
  expect(tokens).toEqual([
    { user_id: member.userId, change_token: expect.any(String) },
    { user_id: owner.userId, change_token: second },
  ])
})

test('failed Git, superseded intents, projection repair and rolled-back removals do not change the token', async t => {
  const { db, git, sync, location, repository, token, changed } = await fixture(t)
  const plan = () => db.transaction(tx => sync.planInstall(tx, location, { ...version, commit }, { skillCode: code }))
  const stale = await plan()
  const current = await plan()
  await expect(sync.run(stale)).rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  git.ensureInstalled.mockRejectedValueOnce(new Error('offline'))
  await expect(sync.run(current)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  expect(await token()).toBeUndefined()
  await sync.run(current)
  const first = await changed()
  await sync.run(current)
  expect((await sync.backfill({ repair: true })).enqueued).toBe(1)
  expect((await sync.recover()).failed).toBe(0)
  expect(await token()).toBe(first)
  await expect(db.transaction(async tx => {
    await sync.planRemove(tx, location)
    throw new Error('rollback')
  })).rejects.toThrow('rollback')
  expect(await repository.installation(owner, code)).toMatchObject(version)
  expect(await token()).toBe(first)
  const removal = await db.transaction(tx => sync.planRemove(tx, location))
  const removed = await changed(first)
  await sync.run(removal)
  await db.transaction(tx => sync.planRemove(tx, location))
  expect(await token()).toBe(removed)
})

test('a rolled-back activation leaves no installation or change token', async t => {
  const { db, repository, token } = await fixture(t)
  const abort: Database = {
    close: () => db.close(),
    transaction: action => db.transaction(async tx => {
      await action(tx)
      throw new Error('abort commit')
    }),
  }
  await expect(new ManagedSkillRepository(abort).install(owner, code, version)).rejects.toThrow('abort commit')
  expect(await repository.installation(owner, code)).toBeNull()
  expect(await token()).toBeUndefined()
})

test('project installs and removal signal the owner, while plugin-only changes do not', async t => {
  const { db, store, changed, token, sync } = await fixture(t)
  const project = (name: string) => store.projectManagement.create(owner, randomUUID(), { name, icon: 'folder', description: '' })
  const plugins = new ManagedPluginRepository(db)
  await plugins.create(owner, definition)
  await plugins.createVersion(owner, code, { commit, packageVersion: '1.0.0', packageDigest: 'd'.repeat(64) })
  const pluginProject = await project('Plugins')
  await plugins.install(owner, code, version)
  await plugins.uninstall(owner, code)
  await plugins.install(owner, code, version, undefined, pluginProject.id)
  await store.projectManagement.remove(owner, pluginProject.id)
  expect(await token()).toBeUndefined()

  const skills = new ManagedSkillRepository(db, sync)
  const { id } = await project('Skills')
  await skills.install(owner, code, version, undefined, id)
  const first = await changed()
  await store.projectManagement.remove(owner, id)
  const removed = await changed(first)
  await store.projectManagement.remove(owner, id)
  expect(await token()).toBe(removed)
  const legacy = await project('Legacy project')
  await skills.install(owner, code, version, undefined, legacy.id)
  const installed = await changed(removed)
  await db.transaction(tx => tx.run('UPDATE projects SET directory_owner_id=NULL WHERE id=CAST($1 AS BIGINT)', [legacy.id]))
  await store.projectManagement.remove(owner, legacy.id)
  await changed(installed)
})

test('market refresh counts as an install only when a different pin takes effect', async t => {
  const { db, git, sync, changed, token } = await fixture(t)
  const market = new MarketQueries(db, sync, async () => code)
  const sourceCode = 'upstream'
  await market.createSource(owner, createMarketSourceSchema.parse({ enabled: true, kind: 'skill', sourceCode, name: 'Origin',
    gitProvider: 'github', repoUrl: 'https://github.com/test/skills', defaultBranch: 'main' }))
  const { id } = await market.createItem(owner, createMarketItemSchema.parse({ kind: 'skill', sourceCode,
    title: 'Summary', summary: 'Example', status: 'published', repoPath: code }))
  const installs = market.skillInstallations
  await db.transaction(tx => publishInternalVersion(tx, id, commit, 1))
  await installs.install(owner, id)
  const first = await changed()
  await db.transaction(tx => publishInternalVersion(tx, id, 'b'.repeat(40), 2))
  expect(await token()).toBe(first)
  await installs.install(owner, id)
  expect(await token()).toBe(first)
  git.ensureInstalled.mockRejectedValueOnce(new Error('offline'))
  await expect(installs.refresh(owner, id)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  expect(await token()).toBe(first)
  expect(await installs.refresh(owner, id)).toMatchObject({ version: 2 })
  const second = await changed(first)
  expect(await installs.refresh(owner, id)).toMatchObject({ version: 2 })
  expect(await token()).toBe(second)
  await installs.uninstall(owner, id)
  const removed = await changed(second)
  await installs.uninstall(owner, id)
  expect(await token()).toBe(removed)
})
