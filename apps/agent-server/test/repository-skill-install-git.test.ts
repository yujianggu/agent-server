import { makePendingInstallsDue, publishInternalVersion } from './synced-skill-fixture.js'
import { randomUUID } from 'node:crypto'
import { expect, test, vi, type TestContext } from 'vitest'
import { createMarketItemSchema, createMarketSourceSchema, createProjectSchema } from '@agent-server/protocol'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MarketQueries } from '../src/adapters/persistence/market.js'
import type { GitSkillFiles } from '../src/modules/managed-skills/git-repository.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'

const initial = snapshot('1', 'original')
const updated = snapshot('2', 'updated')

function snapshot(revision: string, body: string, name = 'sample') {
  return { commit: revision.repeat(40), directories: [], files: [{ path: 'SKILL.md',
    content: Buffer.from('---\nname: ' + name + '\ndescription: Example\n---\n' + body).toString('base64') }] }
}

async function setup(t: TestContext) {
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  t.onTestFinished(() => database.close())
  const actor = { userId: randomUUID() }
  const persistence = new Store(database)
  await persistence.ensureLocalActor(actor)
  const username = 'repo.' + randomUUID()
  await database.transaction(tx => tx.run('UPDATE users SET username=$1 WHERE user_id=$2', [username, actor.userId]))
  const git = {
    read: vi.fn(async (_branch: string, _path: string, commit?: string) => {
      if (commit === initial.commit) return initial
      if (commit === updated.commit) return updated
      throw new Error('Unknown internal Git pin')
    }),
    ensureInstalled: vi.fn(async (_path: string, _files: GitSkillFiles) => undefined),
    removeInstalled: vi.fn(async (_path: string) => undefined),
  }
  const sync = new SkillInstallSync(database, git)
  const market = new MarketQueries(database, sync, async () => 'sample')
  const sourceCode = 'origin-' + randomUUID()
  await market.createSource(actor, createMarketSourceSchema.parse({ enabled: true, kind: 'skill', sourceCode, name: 'Origin',
    gitProvider: 'github', repoUrl: 'https://github.com/test/skills', defaultBranch: 'main' }))
  const card = await market.createItem(actor, createMarketItemSchema.parse({ kind: 'skill', sourceCode, title: 'Sample',
    summary: 'Sample', status: 'published', repoPath: 'sample' }))
  const publish = (revision: typeof initial, version: number) =>
    database.transaction(tx => publishInternalVersion(tx, card.id, revision.commit, version, revision))
  await publish(initial, 1)
  return { actor, username, sourceCode, id: card.id, database, git, persistence, publish, sync, store: market.skillInstallations }
}

test('repository install and refresh pin internal Git bytes and uninstall clears the last Git reference', async t => {
  const { actor, username, sourceCode, id, git, store, publish, database } = await setup(t)
  const added = await store.install(actor, id)
  const root = `${username}/${sourceCode}/sample`
  const oldPath = `${root}/v1`
  const newPath = `${root}/v2`
  expect(added).toMatchObject({ version: 1, latestVersion: 1, commit: initial.commit })
  expect(git.read).toHaveBeenCalledWith('external/' + sourceCode, 'skills/sample', initial.commit)
  expect(git.ensureInstalled).toHaveBeenCalledWith(oldPath, expect.objectContaining({ files: initial.files }))
  expect(await store.install(actor, id)).toEqual(added)
  await publish(updated, 2)
  await database.transaction(tx => tx.run("UPDATE market_items SET title='New title' WHERE id=CAST($1 AS BIGINT)", [id]))
  expect(await store.list(actor, 'user')).toMatchObject([{ ...added, latestVersion: 2 }])
  expect(await store.sources(actor, id)).toEqual(initial)
  const result = await store.refresh(actor, id)
  expect(result).toMatchObject({ installedAt: added.installedAt, commit: updated.commit, version: 2, title: 'New title' })
  expect(await store.sources(actor, id)).toEqual(updated)
  expect(git.ensureInstalled).toHaveBeenCalledWith(newPath, expect.objectContaining({ files: updated.files }))
  expect(git.removeInstalled).toHaveBeenCalledWith(oldPath)
  await store.uninstall(actor, id)
  expect(git.removeInstalled).toHaveBeenCalledWith(newPath)
  expect(await store.list(actor, 'user')).toEqual([])
})

test.for(['install', 'refresh'] as const)('rejects skill code drift during %s before any Git write', async (action, t) => {
  const { actor, id, git, store, publish } = await setup(t)
  if (action === 'refresh') await store.install(actor, id)
  await publish(updated, 2)
  const before = await store.list(actor, 'user')
  git.ensureInstalled.mockClear()
  git.read.mockResolvedValueOnce(snapshot('2', 'different skill', 'renamed'))
  await expect(store[action](actor, id)).rejects.toMatchObject({ code: 'SKILL_INSTALL_CODE_CHANGED', status: 409 })
  expect(await store.list(actor, 'user')).toEqual(before)
  expect(git.ensureInstalled).not.toHaveBeenCalled()
  expect(git.removeInstalled).not.toHaveBeenCalled()
  if (action === 'refresh') expect(await store.sources(actor, id)).toEqual(initial)
})

test('an unsynchronized repository card never attempts an upstream or internal Git read', async t => {
  const { actor, id, store, database, git } = await setup(t)
  await database.transaction(tx => tx.run(`UPDATE market_items SET sync_managed=FALSE, market_commit=NULL,
    version_number=NULL, content_hash=NULL WHERE id=CAST($1 AS BIGINT)`, [id]))
  await expect(store.install(actor, id)).rejects.toMatchObject({ code: 'MARKET_SKILL_NOT_SYNCED' })
  expect(git.read).not.toHaveBeenCalled()
  expect(await store.list(actor, 'user')).toEqual([])
})

test('checked installs cannot silently resume an older pending operation or accept a stale card', async t => {
  const { actor, id, store, git, publish } = await setup(t)
  git.read.mockRejectedValueOnce(new Error('Git unavailable'))
  await expect(store.install(actor, id)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  await publish(updated, 2)
  for (const expected of [1, 2]) {
    await expect(store.install(actor, id, undefined, undefined, expected))
      .rejects.toMatchObject({ code: 'MARKET_ITEM_CHANGED', status: 409 })
  }
  expect(git.ensureInstalled).not.toHaveBeenCalled()
  expect(await store.list(actor, 'user')).toEqual([])
  await expect(store.install(actor, id)).resolves.toMatchObject({ version: 1, latestVersion: 2 })
})

test('a queued retry reads its original internal commit even after a later sync', async t => {
  const { actor, id, store, database, git, publish, sourceCode, sync } = await setup(t)
  git.read.mockRejectedValueOnce(new Error('Git unavailable'))
  await expect(store.install(actor, id)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  await publish(updated, 2)
  await database.transaction(tx => makePendingInstallsDue(tx, 'skill'))
  expect(await sync.recover()).toEqual({ processed: 1, failed: 0 })
  expect(git.read).toHaveBeenLastCalledWith('external/' + sourceCode, 'skills/sample', initial.commit)
  expect(await store.list(actor, 'user')).toMatchObject([{ commit: initial.commit, version: 1, latestVersion: 2 }])
})

test('unpublished cards cannot be installed or refreshed but installed bytes remain readable', async t => {
  const { actor, id, store, database, git } = await setup(t)
  await store.install(actor, id)
  await database.transaction(tx => tx.run("UPDATE market_items SET status='unlisted' WHERE id=CAST($1 AS BIGINT)", [id]))
  await expect(store.refresh(actor, id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(store.install(actor, id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await store.sources(actor, id)).toEqual(initial)
  expect((await store.list(actor, 'user'))[0]).not.toHaveProperty('latestVersion')
  expect(git.ensureInstalled).toHaveBeenCalledTimes(1)
})

test('a Git failure leaves the previous version effective and retries the internal pin', async t => {
  const { actor, id, git, store, publish, sourceCode } = await setup(t)
  await store.install(actor, id)
  await publish(updated, 2)
  git.ensureInstalled.mockRejectedValueOnce(new Error('simulate temporary Git outage'))
  await expect(store.refresh(actor, id)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  expect(await store.list(actor, 'user')).toMatchObject([{ commit: initial.commit }])
  expect(await store.refresh(actor, id)).toMatchObject({ commit: updated.commit, version: 2 })
  expect(git.read).toHaveBeenLastCalledWith('external/' + sourceCode, 'skills/sample', updated.commit)
})

test('the owner retains a shared version path until both their personal and project installs are removed', async t => {
  const { actor, username, sourceCode, id, git, persistence, store, publish } = await setup(t)
  const project = await persistence.projectManagement.create(actor, randomUUID(), createProjectSchema.parse({ name: 'Customer', description: 'Customer work', icon: 'folder' }))
  const member = { userId: randomUUID() }
  await persistence.ensureLocalActor(member)
  await expect(store.install(member, id, project.id)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(git.read).not.toHaveBeenCalled()
  const personal = await store.install(actor, id)
  const local = await store.install(actor, id, project.id)
  expect(local.commit).toBe(personal.commit)
  expect(await store.list(member, 'project')).toEqual([])
  await expect(store.list(member, 'project', project.id)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(store.sources(member, id, project.id)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const path = `${username}/${sourceCode}/sample/v1`
  expect(git.ensureInstalled.mock.calls.map(call => call[0])).toEqual([path, path])
  await publish(updated, 2)
  await store.refresh(actor, id)
  expect(git.removeInstalled).not.toHaveBeenCalled()
  expect(await store.sources(actor, id, project.id)).toEqual(initial)
  expect(await store.list(actor, 'project', project.id)).toMatchObject([{ version: 1, latestVersion: 2 }])
  await store.uninstall(actor, id, project.id)
  expect(git.removeInstalled).toHaveBeenCalledWith(path)
  expect(await store.sources(actor, id)).toEqual(updated)
})

test('a pending operation cannot activate after its card is unlisted', async t => {
  const { actor, id, store, database, git, sync } = await setup(t)
  git.ensureInstalled.mockRejectedValueOnce(new Error('temporary Git outage'))
  await expect(store.install(actor, id)).rejects.toThrow()
  await database.transaction(async tx => {
    await tx.run("UPDATE market_items SET status='unlisted' WHERE id=CAST($1 AS BIGINT)", [id])
    await makePendingInstallsDue(tx, 'skill')
  })
  await sync.recover()
  expect(await store.list(actor, 'user')).toEqual([])
  expect(git.ensureInstalled).toHaveBeenCalledTimes(1)
})

test('a migrated card resumes its UUID Git intent using the canonical ID and keeps its installed path', async t => {
  const { actor, username, sourceCode, id, database, git, store } = await setup(t)
  const legacy = randomUUID()
  await database.transaction(tx => tx.run(`INSERT INTO market_item_legacy_ids (legacy_id, item_id)
    VALUES ($1, CAST($2 AS BIGINT))`, [legacy, id]))
  git.ensureInstalled.mockRejectedValueOnce(new Error('temporary Git outage'))
  await expect(store.install(actor, legacy.toUpperCase())).rejects.toThrow()
  expect(await store.install(actor, id)).toMatchObject({ itemId: id, commit: initial.commit })
  const [path] = git.ensureInstalled.mock.calls[0]!
  expect(path).toBe(`${username}/${sourceCode}/sample/v1`)
  expect(git.ensureInstalled.mock.calls.map(call => call[0])).toEqual([path, path])
  expect(await store.sources(actor, legacy.toUpperCase())).toMatchObject({ commit: initial.commit })
  expect(await store.uninstall(actor, legacy.toUpperCase())).toBe(id)
  expect(git.removeInstalled).toHaveBeenCalledWith(path)
  expect(await store.list(actor, 'user')).toEqual([])
})

test.for(['install', 'refresh'] as const)('rejects a mismatched skill digest before Git writes during %s', async (action, t) => {
  const { actor, id, git, store, publish } = await setup(t)
  if (action === 'refresh') await store.install(actor, id)
  await publish(updated, 2)
  const previous = await store.list(actor, 'user')
  git.ensureInstalled.mockClear()
  git.read.mockResolvedValueOnce(snapshot('2', 'modified'))
  await expect(store[action](actor, id)).rejects.toMatchObject({ code: 'SKILL_SOURCE_INVALID', status: 422 })
  expect(await store.list(actor, 'user')).toEqual(previous)
  expect(git.ensureInstalled).not.toHaveBeenCalled()
  expect(git.removeInstalled).not.toHaveBeenCalled()
})

test('a mismatched internal commit cannot be activated or returned as installed bytes', async t => {
  const { actor, id, store, git } = await setup(t)
  git.read.mockResolvedValueOnce(updated)
  await expect(store.install(actor, id)).rejects.toMatchObject({ code: 'SKILL_SOURCE_INVALID' })
  expect(await store.list(actor, 'user')).toEqual([])
  expect(git.ensureInstalled).not.toHaveBeenCalled()
  await store.install(actor, id)
  git.read.mockResolvedValueOnce(updated)
  await expect(store.sources(actor, id)).rejects.toMatchObject({ code: 'SKILL_SOURCE_INVALID' })
  expect(await store.sources(actor, id)).toEqual(initial)
})

test('an immutable internal entry with the wrong code never causes a permanent cleanup retry', async t => {
  const { actor, id, store, git, sync, database } = await setup(t)
  git.read.mockResolvedValue(snapshot('1', 'bad entry', 'renamed'))
  await expect(store.install(actor, id)).rejects.toMatchObject({ code: 'SKILL_INSTALL_CODE_CHANGED' })
  expect((await sync.recover()).failed).toBe(0)
  expect(await database.transaction(tx => tx.rows(
    "SELECT id FROM package_install_git_operations WHERE package_kind='skill' AND status='pending'"))).toEqual([])
  expect(git.ensureInstalled).not.toHaveBeenCalled()
  expect(git.removeInstalled).not.toHaveBeenCalled()
})
