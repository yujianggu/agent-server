import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { createMarketItemSchema, createMarketSourceSchema } from '@agent-server/protocol'
import { expect, test, vi, type TestContext } from 'vitest'
import { openDatabase, type Database } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MarketQueries } from '../src/adapters/persistence/market.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { activate, effective } from '../src/modules/managed-skills/install-state.js'
import { packageTransaction } from '../src/modules/managed-skills/records.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { currentResourceToken, markResourceChange, markSystemResourceChange } from '../src/modules/managed-skills/resource-changes.js'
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
      "SELECT user_id, resource_type, change_token FROM user_resource_changes WHERE resource_type='skill'"))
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

async function pluginFixture(t: TestContext, databaseUrl?: string) {
  const base = await fixture(t, databaseUrl)
  const { db } = base
  const pluginToken = () => db.transaction(tx => currentResourceToken(tx, owner.userId, 'plugin'))
  const plugins = new ManagedPluginRepository(db)
  await plugins.create(owner, definition)
  await plugins.createVersion(owner, code, { commit, packageVersion: '1.0.0', packageDigest: 'd'.repeat(64) })
  return { ...base, pluginToken, plugins }
}

test.for(engines)('plugin installs, changes and removals signal only effective writes (%s)', async (databaseUrl, t) => {
  const { plugins, pluginToken, token } = await pluginFixture(t, databaseUrl)
  expect(await pluginToken()).toBeNull()
  await plugins.install(owner, code, version)
  const installedPlugin = await pluginToken()
  expect(installedPlugin).toBeTruthy()
  await plugins.install(owner, code, version)
  expect(await pluginToken()).toBe(installedPlugin)
  await plugins.createVersion(owner, code, { commit: 'e'.repeat(40), packageVersion: '2.0.0', packageDigest: 'f'.repeat(64) })
  expect(await pluginToken()).toBe(installedPlugin)
  await plugins.install(owner, code, { ...version, version: 2 })
  const upgraded = await pluginToken()
  expect(upgraded).not.toBe(installedPlugin)
  await plugins.uninstall(owner, code)
  const uninstalled = await pluginToken()
  expect(uninstalled).toBeTruthy()
  expect(uninstalled).not.toBe(upgraded)
  await plugins.uninstall(owner, code)
  expect(await pluginToken()).toBe(uninstalled)
  expect(await token()).toBeUndefined()
})

test.for(engines)('project removal marks each installed kind independently (%s)', async (databaseUrl, t) => {
  const { db, store, changed, token, sync, plugins, pluginToken } = await pluginFixture(t, databaseUrl)
  const project = (name: string) => store.projectManagement.create(owner, randomUUID(), { name, icon: 'folder', description: '' })
  const pluginProject = await project('Plugins')
  await plugins.install(owner, code, version, undefined, pluginProject.id)
  const inProject = await pluginToken()
  expect(inProject).toBeTruthy()
  await store.projectManagement.remove(owner, pluginProject.id)
  const afterRemoval = await pluginToken()
  expect(afterRemoval).not.toBe(inProject)
  expect(await token()).toBeUndefined()

  const skills = new ManagedSkillRepository(db, sync)
  const { id } = await project('Skills')
  await skills.install(owner, code, version, undefined, id)
  const first = await changed()
  expect(await pluginToken()).toBe(afterRemoval)
  await plugins.install(owner, code, version, undefined, id)
  const projectPlugin = await pluginToken()
  expect(await token()).toBe(first)
  await store.projectManagement.remove(owner, id)
  const removed = await changed(first)
  const removedPlugin = await pluginToken()
  expect(removedPlugin).not.toBe(projectPlugin)
  await store.projectManagement.remove(owner, id)
  expect(await token()).toBe(removed)
  expect(await pluginToken()).toBe(removedPlugin)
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
  const snapshot = await git.read('external/' + sourceCode, 'skills/' + code, commit)
  await db.transaction(tx => publishInternalVersion(tx, id, commit, 1, snapshot))
  await installs.install(owner, id)
  const first = await changed()
  await db.transaction(tx => publishInternalVersion(tx, id, 'b'.repeat(40), 2, snapshot))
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

test.for(engines)('system and user tokens are isolated per kind, including rollback (%s)', async (databaseUrl, t) => {
  const { db } = await fixture(t, databaseUrl)
  const all = () => db.transaction(async tx => ({
    user: await currentResourceToken(tx, owner.userId, 'skill'),
    plugin: await currentResourceToken(tx, owner.userId, 'plugin', true),
    system: await currentResourceToken(tx, '_system', 'skill'),
    sharedPlugin: await currentResourceToken(tx, '_system', 'plugin', true),
  }))
  await db.transaction(async tx => {
    await markResourceChange(tx, owner.userId, 'skill')
    await markResourceChange(tx, owner.userId, 'plugin')
    await markSystemResourceChange(tx, 'skill')
    await markSystemResourceChange(tx, 'plugin')
  })
  const before = await all()
  expect(Object.values(before)).not.toContain(null)
  expect(new Set(Object.values(before)).size).toBe(4)
  await expect(db.transaction(async tx => {
    await markSystemResourceChange(tx, 'plugin')
    await markResourceChange(tx, owner.userId, 'plugin')
    throw new Error('rollback')
  })).rejects.toThrow('rollback')
  expect(await all()).toEqual(before)
  await db.transaction(tx => markSystemResourceChange(tx, 'plugin'))
  const after = await all()
  expect(after).toEqual({ ...before, sharedPlugin: expect.any(String) })
  expect(after.sharedPlugin).not.toBe(before.sharedPlugin)
})

test.for(engines)('repairing missing plugin metadata on a pinned commit leaves installation and marker stamps alone (%s)', async (databaseUrl, t) => {
  const { db } = await fixture(t, databaseUrl)
  const userId = owner.userId
  const location = { ownerUserId: userId, skillKey: 'repo_123' }
  const metadata = { sourceCode: 'external', sourceName: 'External', title: 'Original', contentHash: '1'.repeat(64) }
  const inventory = { packageDigest: '2'.repeat(64), packageVersion: '1.0.0', pluginSkills: [] }
  const activation = { ...location, skillCode: code, scopeType: 'user' as const, scopeId: userId,
    versionNumber: 1, source: 'repository' as const, sourceCommit: commit, releaseRequestId: null }
  await db.transaction(async raw => {
    const tx = packageTransaction(raw, 'plugin')
    await tx.run(`INSERT INTO market_sources (source_code, kind, name, git_provider, repo_url, default_branch, enabled)
      VALUES ('external', 'plugin', 'External', 'github', 'https://github.com/test/plugins', 'main', false)`)
    await tx.run(`INSERT INTO market_items (id, source_code, kind, plugin_code, title, summary, tags, repo_path, status, published_at)
      VALUES (123, 'external', 'plugin', $1, 'New', 'Example', $2, 'tools', 'unlisted', now())`, [code, []])
    await activate(tx, { ...activation, payload: { metadata } }, undefined)
  })
  const read = () => db.transaction(async tx => {
    const [row] = await tx.rows<{ installed_at: Date; installation_metadata: unknown }>(`SELECT installed_at, installation_metadata
      FROM managed_package_installations WHERE package_kind='plugin' AND user_id=$1`, [userId])
    return { ...row, token: await currentResourceToken(tx, userId, 'plugin') }
  })
  const before = await read()
  const repair = (contentHash = metadata.contentHash) => db.transaction(async raw => {
    const tx = packageTransaction(raw, 'plugin')
    const payload = { metadata: { ...metadata, ...inventory, title: 'New', contentHash } }
    await activate(tx, { ...activation, payload }, await effective(tx, location))
  })
  await repair('3'.repeat(64))
  expect(await read()).toEqual(before)
  await repair()
  await repair()
  expect(await read()).toEqual({ ...before, installation_metadata: { ...metadata, ...inventory } })
})
