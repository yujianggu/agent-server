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

function snapshot(revision: string, body: string) {
  return { commit: revision.repeat(40), directories: [], files: [{ path: 'SKILL.md',
    content: Buffer.from('---\nname: sample\ndescription: Example\n---\n' + body).toString('base64') }] }
}

async function setup(t: TestContext) {
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  t.onTestFinished(() => database.close())
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  const persistence = new Store(database)
  await persistence.ensureLocalActor(actor)
  const git = {
    read: vi.fn(async () => { throw new Error('Repository installs must read the stored snapshot') }),
    ensureInstalled: vi.fn(async (_path: string, _files: GitSkillFiles) => undefined),
    removeInstalled: vi.fn(async (_path: string) => undefined),
  }
  const sync = new SkillInstallSync(database, git)
  const market = new MarketQueries(database, sync)
  const sourceCode = 'origin-' + randomUUID()
  await market.createSource(actor, createMarketSourceSchema.parse({ kind: 'skill', sourceCode, name: 'Origin',
    gitProvider: 'github', repoUrl: 'https://github.com/test/skills', defaultBranch: 'main' }))
  const card = await market.createItem(actor, createMarketItemSchema.parse({ kind: 'skill', sourceCode, title: 'Sample',
    summary: 'Sample', status: 'published', repoPath: 'sample' }))
  return { actor, id: card.id, database, git, persistence, store: market.skillInstallations }
}

test('repository install and refresh pin snapshot bytes and uninstall clears the last Git reference', async t => {
  const { actor, id, git, store } = await setup(t)
  const load = vi.fn(async () => initial)
  const added = await store.install(actor, id, undefined, load)
  const key = 'repo_' + id
  const root = `workspaces/${actor.workspaceId}/users/${actor.userId}/${key}`
  const oldPath = `${root}/${initial.commit}/${key}`
  const newPath = `${root}/${updated.commit}/${key}`
  expect(git.ensureInstalled).toHaveBeenCalledWith(oldPath, expect.objectContaining({ files: initial.files }))
  expect(await store.install(actor, id, undefined, load)).toEqual(added)
  expect(load).toHaveBeenCalledTimes(1)
  const unchanged = await store.refresh(actor, id, undefined, async () => ({ ...initial, commit: '3'.repeat(40) }))
  expect(unchanged).toEqual(added)
  const result = await store.refresh(actor, id, undefined, async () => updated)
  expect(result).toMatchObject({ installedAt: added.installedAt, commit: updated.commit })
  expect(await store.sources(actor, id)).toMatchObject({ files: updated.files })
  expect(git.ensureInstalled).toHaveBeenCalledWith(newPath, expect.objectContaining({ files: updated.files }))
  expect(git.removeInstalled).toHaveBeenCalledWith(oldPath)
  await store.uninstall(actor, id)
  expect(git.removeInstalled).toHaveBeenCalledWith(newPath)
  expect(await store.list(actor, 'user')).toEqual([])
})

test('uninstall while the external fetch is in flight prevents a late install from taking effect', async t => {
  const { actor, id, store, git } = await setup(t)
  let begin!: () => void
  let finish!: (value: typeof initial) => void
  const started = new Promise<void>(resolve => { begin = resolve })
  const files = new Promise<typeof initial>(resolve => { finish = resolve })
  const pending = store.install(actor, id, undefined, async () => { begin(); return files })
  await started
  await store.uninstall(actor, id)
  finish(initial)
  await expect(pending).rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  expect(await store.list(actor, 'user')).toEqual([])
  expect(git.ensureInstalled).not.toHaveBeenCalled()
})

test('a Git failure leaves the previous external version effective and retries from the stored snapshot', async t => {
  const { actor, id, git, store } = await setup(t)
  await store.install(actor, id, undefined, async () => initial)
  git.ensureInstalled.mockRejectedValueOnce(new Error('simulate temporary Git outage'))
  await expect(store.refresh(actor, id, undefined, async () => updated)).rejects.toThrow()
  expect(await store.list(actor, 'user')).toMatchObject([{ commit: initial.commit }])
  const offline = vi.fn(async () => { throw new Error('upstream is offline') })
  const result = await store.refresh(actor, id, undefined, offline)
  expect(result.commit).toBe(updated.commit)
  expect(offline).not.toHaveBeenCalled()
})

test('the owner retains a shared version path until both their personal and project installs are removed', async t => {
  const { actor, id, git, persistence, store } = await setup(t)
  const project = await persistence.projectManagement.create(actor, randomUUID(), createProjectSchema.parse({ name: 'Customer', description: 'Customer work', icon: 'folder' }))
  const member = { workspaceId: actor.workspaceId, userId: randomUUID() }
  await persistence.ensureLocalActor(member)
  const load = vi.fn(async () => initial)
  await expect(store.install(member, id, project.id, load)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(load).not.toHaveBeenCalled()
  const personal = await store.install(actor, id, undefined, load)
  const local = await store.install(actor, id, project.id, load)
  expect(local.commit).toBe(personal.commit)
  expect(await store.list(member, 'project')).toEqual([])
  await expect(store.list(member, 'project', project.id)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(store.sources(member, id, project.id)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(new Set(git.ensureInstalled.mock.calls.map(call => call[0])).size).toBe(1)
  await store.uninstall(actor, id)
  expect(git.removeInstalled).not.toHaveBeenCalled()
  expect(await store.list(actor, 'project', project.id)).toMatchObject([{ commit: initial.commit }])
  await store.uninstall(actor, id, project.id)
  expect(git.removeInstalled).toHaveBeenCalledTimes(1)
})

test('a slower refresh returns the installed version chosen by the first completed refresh', async t => {
  const { actor, id, store } = await setup(t)
  await store.install(actor, id, undefined, async () => initial)
  let begin!: () => void
  let finish!: (value: typeof initial) => void
  const started = new Promise<void>(resolve => { begin = resolve })
  const delayed = new Promise<typeof initial>(resolve => { finish = resolve })
  const slower = store.refresh(actor, id, undefined, async () => { begin(); return delayed })
  await started
  await store.refresh(actor, id, undefined, async () => updated)
  finish(snapshot('3', 'intervening upstream version'))
  expect((await slower).commit).toBe(updated.commit)
})

test('a migrated card resumes its UUID Git intent using the canonical ID and keeps its installed path', async t => {
  const { actor, id, database, git, store } = await setup(t)
  const legacy = randomUUID()
  await database.transaction(tx => tx.run(`INSERT INTO market_item_legacy_ids (workspace_id, legacy_id, item_id)
    VALUES ($1, $2, CAST($3 AS BIGINT))`, [actor.workspaceId, legacy, id]))
  git.ensureInstalled.mockRejectedValueOnce(new Error('temporary Git outage'))
  await expect(store.install(actor, legacy.toUpperCase(), undefined, async () => initial)).rejects.toThrow()
  const offline = vi.fn(async () => { throw new Error('upstream is offline') })
  expect(await store.install(actor, id, undefined, offline)).toMatchObject({ itemId: id, commit: initial.commit })
  expect(offline).not.toHaveBeenCalled()
  const [path] = git.ensureInstalled.mock.calls[0]!
  expect(path).toContain('/repo_' + legacy + '/')
  expect(git.ensureInstalled.mock.calls.map(call => call[0])).toEqual([path, path])
  expect(await store.sources(actor, legacy.toUpperCase())).toMatchObject({ commit: initial.commit })
  expect(await store.uninstall(actor, legacy.toUpperCase())).toBe(id)
  expect(git.removeInstalled).toHaveBeenCalledWith(path)
  expect(await store.list(actor, 'user')).toEqual([])
})
