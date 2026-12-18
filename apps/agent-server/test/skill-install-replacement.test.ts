import { makePendingInstallsDue, publishInternalVersion } from './synced-skill-fixture.js'
import { createHash, randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { expect, test, vi, type TestContext } from 'vitest'
import { createMarketItemSchema, createMarketSourceSchema, createProjectSchema } from '@agent-server/protocol'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MarketQueries } from '../src/adapters/persistence/market.js'
import { lockInstallCatalog } from '../src/adapters/persistence/skill-install-git-operations.js'
import { withAuditUser } from '../src/audit-actor.js'
import type { GitSkillFiles } from '../src/modules/managed-skills/git-repository.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { ServiceError } from '../src/service-error.js'

const actor = { userId: 'owner' }
const username = 'report.owner'
const location = { ownerUserId: actor.userId, skillKey: '9007199254740993' }
const pin = { source: 'mine' as const, version: 1, commit: 'a'.repeat(40) }

function snapshot(name: string, body: string, commit = pin.commit) {
  const text = '---\nname: ' + JSON.stringify(name) + '\ndescription: Example\n---\n' + body
  return { commit, directories: [], files: [{ path: 'SKILL.md', content: Buffer.from(text).toString('base64') }] }
}

const first = snapshot('report', 'first upstream')
const second = snapshot('REPORT', 'second upstream')

async function confirmation(action: Promise<unknown>, currentSource: 'repository' | 'mine', skillCode = 'report') {
  const error: unknown = await action.then(() => undefined, failure => failure)
  expect(error).toMatchObject({ code: 'SKILL_INSTALL_REPLACEMENT_REQUIRED', status: 409,
    details: { skillReplacement: { skillCode, currentSource, replacementToken: expect.stringMatching(/^[a-f0-9]{64}$/) } } })
  return (error as ServiceError).details!.skillReplacement!.replacementToken
}

type FixtureOptions = { databaseUrl?: string; codes?: readonly [string, string] }

async function fixture(t: TestContext, { databaseUrl, codes = ['report', 'report'] }: FixtureOptions = {}) {
  const db = await openDatabase({ databaseUrl })
  t.onTestFinished(() => db.close())
  const platform = new Store(db)
  await platform.ensureLocalActor(actor)
  await db.transaction(tx => tx.run('UPDATE users SET username=$1 WHERE user_id=$2', [username, actor.userId]))
  const paths = new Set<string>()
  const internal = new Map<string, ReturnType<typeof snapshot>>()
  const git = {
    read: vi.fn(async (branch: string, _path: string, commit?: string) => {
      if (!branch.startsWith('external/')) return snapshot('report', 'my version')
      const files = internal.get(branch + '/' + commit)
      if (!files) throw new Error('No such internal version')
      return files
    }),
    ensureInstalled: vi.fn(async (path: string, _files: GitSkillFiles) => { paths.add(path) }),
    removeInstalled: vi.fn(async (path: string) => { paths.delete(path) }),
  }
  const sync = new SkillInstallSync(db, git)
  const market = new MarketQueries(db, sync, async (_source, input) => input.repoPath === 'first' ? codes[0] : codes[1])
  const item = async (repoPath: string) => {
    const sourceCode = 'upstream-' + repoPath
    await market.createSource(actor, createMarketSourceSchema.parse({ enabled: true, kind: 'skill', sourceCode, name: 'Origin ' + repoPath,
      gitProvider: 'github', repoUrl: 'https://github.com/example/' + repoPath, defaultBranch: 'main' }))
    return market.createItem(actor, createMarketItemSchema.parse({ kind: 'skill', sourceCode,
      title: 'Same display title', summary: 'Example', status: 'published', repoPath }))
  }
  const a = (await item('first')).id
  const b = (await item('second')).id
  const store = market.skillInstallations
  const publish = async (id: string, files: ReturnType<typeof snapshot>, version = 1) => {
    const branch = 'external/upstream-' + (id === a ? 'first' : 'second')
    internal.set(branch + '/' + files.commit, files)
    await db.transaction(tx => publishInternalVersion(tx, id, files.commit, version, files))
  }
  const install = async (id: string, files: ReturnType<typeof snapshot>, token?: string, projectId?: string) => {
    await publish(id, files)
    return store.install(actor, id, projectId, token)
  }
  const rows = (projectId?: string) => db.transaction(tx => tx.rows<{
    id: number | string; source: string; package_id: string | null; package_code: string; repository_item_id: number | string | null; source_commit: string
  }>(`SELECT id, source, package_id, package_code, repository_item_id, source_commit FROM managed_package_installations
    WHERE package_kind='skill' AND ${projectId ? 'project_id=CAST($1 AS BIGINT)' : 'user_id=$1'} ORDER BY id`, [projectId ?? actor.userId]))
  return { db, platform, sync, git, paths, a, b, store, install, publish, rows }
}

async function managedFixture(t: TestContext) {
  const setup = await fixture(t)
  const { db, sync } = setup
  await withAuditUser(actor.userId, () => db.transaction(async tx => {
    await tx.run(`INSERT INTO managed_packages (package_kind, id, package_code, name, summary)
      VALUES ('skill', CAST($1 AS BIGINT),'report','My report','Summary')`,
      [location.skillKey])
    await tx.run(`INSERT INTO managed_package_versions (package_kind, package_id,version_number,draft_commit,name,summary,
      confirmed_by,confirmed_at) VALUES ('skill', CAST($2 AS BIGINT),1,$1,'My report','Summary','owner',now())`, [pin.commit, location.skillKey])
  }))
  const mine = async (replacementToken?: string) => sync.run(await db.transaction(async tx => {
    await lockInstallCatalog(tx)
    return sync.planInstall(tx, location, pin, { skillCode: 'report', replacementToken })
  }))
  return { ...setup, mine }
}

const engines = [undefined, ...(isBuiltin('node:sqlite') ? ['sqlite::memory:'] : [])]

test.for(engines)('replaces by normalized SKILL.md name within a scope even on identical commits (%s)', async (databaseUrl, t) => {
  const { a, b, platform, git, install, store, rows, db, sync } = await fixture(t, { databaseUrl, codes: ['résumé', 'résumé'] })
  const ownerProject = await platform.projectManagement.create(actor, randomUUID(), createProjectSchema.parse({
    name: 'Customer', description: 'Customer work', icon: 'folder' }))
  const other = { userId: 'other' }
  await platform.ensureLocalActor(other)
  const initial = snapshot('  RE\u0301SUME\u0301  ', 'old')
  const replacement = snapshot('résumé', 'new')
  await install(a, initial)
  await install(a, initial, undefined, ownerProject.id)
  await store.install(other, a)
  const [original] = await rows()
  const [projectOriginal] = await rows(ownerProject.id)
  expect(original?.package_code).toBe('résumé')
  expect(projectOriginal?.package_code).toBe('résumé')
  const [originalPath] = git.ensureInstalled.mock.calls[0]!
  const segment = '~' + createHash('sha256').update('résumé').digest('hex')
  expect(originalPath).toBe(`${username}/upstream-first/${segment}/v1`)
  expect(git.read).toHaveBeenCalledWith('external/upstream-first', 'skills/' + segment, initial.commit)
  expect(git.ensureInstalled.mock.calls[1]![0]).toBe(originalPath)
  const token = await confirmation(install(b, replacement), 'repository', 'résumé')
  expect(git.ensureInstalled).toHaveBeenCalledTimes(3)
  expect(await rows()).toEqual([original])
  await install(b, replacement, token)
  expect(git.ensureInstalled).toHaveBeenLastCalledWith(
    `${username}/upstream-second/${segment}/v1`, expect.anything())
  expect(await rows()).toMatchObject([{ id: original!.id, source: 'repository', package_id: null }])
  expect(await store.sources(actor, b)).toMatchObject({ files: replacement.files })
  await expect(store.sources(actor, a)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await store.sources(other, a)).toMatchObject({ files: initial.files })
  expect(await rows(ownerProject.id)).toEqual([projectOriginal])
  const reader = new ManagedSkillRepository(db, sync)
  const selected = async (projectId?: string) => (await reader.effectiveInstallations(actor, projectId))
    .items.filter(pin => pin.skillCode === 'résumé')
  expect(await selected()).toEqual([{ skillCode: 'résumé', source: 'repository', scope: 'user', itemId: b, version: 1, commit: replacement.commit }])
  expect(await selected(ownerProject.id)).toEqual([{ skillCode: 'résumé', source: 'repository', scope: 'project',
    projectId: ownerProject.id, itemId: a, version: 1, commit: initial.commit }])
  expect(git.removeInstalled).not.toHaveBeenCalledWith(originalPath)
  await expect(install(b, replacement, token, ownerProject.id)).rejects.toMatchObject({ status: 409 })
  const projectToken = await confirmation(install(b, replacement, undefined, ownerProject.id), 'repository', 'résumé')
  await install(b, replacement, projectToken, ownerProject.id)
  expect(await rows(ownerProject.id)).toMatchObject([{ id: projectOriginal!.id }])
  expect(await store.sources(actor, b, ownerProject.id)).toMatchObject({ files: replacement.files })
  expect(git.removeInstalled).toHaveBeenCalledWith(originalPath)
  await store.uninstall(actor, a)
  expect(await store.list(actor, 'user')).toMatchObject([{ itemId: b }])
})

test('long repository codes use a safe directory without changing the stored code', async t => {
  const code = 'a'.repeat(129)
  const { a, install, paths, rows } = await fixture(t, { codes: [code, 'report'] })
  const upstream = snapshot(code, 'long code')
  await install(a, upstream)
  const segment = '~' + createHash('sha256').update(code).digest('hex')
  expect([...paths]).toEqual([`${username}/upstream-first/${segment}/v1`])
  expect(await rows()).toMatchObject([{ package_code: code }])
})

test('replacement compares the project and both pinned sources, asking again after a project rename', async t => {
  const { a, b, db, platform, store, install, publish } = await fixture(t, { databaseUrl: 'sqlite::memory:' })
  const project = await platform.projectManagement.create(actor, randomUUID(), { name: '研发', description: '测试', icon: 'folder' })
  await install(a, first, undefined, project.id)
  await publish(b, second, 3)
  const replace = (token?: string) => store.install(actor, b, project.id, token)
  const conflict = await replace().catch((error: ServiceError) => error)
  expect(conflict).toMatchObject({ status: 409, details: { skillReplacement: {
    project: { id: project.id, name: '研发' }, skillCode: 'report',
    currentSource: 'repository', currentVersion: 1, currentSourceInfo: { sourceCode: 'upstream-first', sourceName: 'Origin first' },
    targetSource: 'repository', targetVersion: 3, targetSourceInfo: { sourceCode: 'upstream-second', sourceName: 'Origin second' },
  } } })
  const token = (conflict as ServiceError).details!.skillReplacement!.replacementToken
  await db.transaction(tx => tx.run('UPDATE projects SET name=$1 WHERE id=CAST($2 AS BIGINT)', ['研发二组', project.id]))
  await expect(replace(token)).rejects.toMatchObject({ status: 409, details: { skillReplacement: {
    project: { id: project.id, name: '研发二组' }, replacementToken: expect.not.stringMatching(token),
  } } })
  const confirmed = await confirmation(replace(), 'repository')
  expect(await replace(confirmed)).toMatchObject({ projectId: project.id, itemId: b, version: 3 })
})

test('different names with the same display title insert rows and a refresh only updates its own row', async t => {
  const { a, b, install, store, rows, publish } = await fixture(t, { codes: ['report', 'another'] })
  await install(a, first)
  await install(b, snapshot('another', 'other skill'))
  const before = await rows()
  expect(before.map(row => row.package_code)).toEqual(['report', 'another'])
  const updated = snapshot('Report', 'edited', 'b'.repeat(40))
  await publish(a, updated, 2)
  await store.refresh(actor, a)
  expect(await rows()).toEqual([{ ...before[0], source_commit: updated.commit }, before[1]])
})

test('replaces repository and mine in both directions without allowing stale uninstalls to delete the winner', async t => {
  const { a, b, store, install, rows, mine, db, sync, paths } = await managedFixture(t)
  await install(a, first)
  const [original] = await rows()
  await mine(await confirmation(mine(), 'repository'))
  expect(await rows()).toMatchObject([{ id: original!.id, package_id: location.skillKey, source: 'mine', repository_item_id: null }])
  await store.uninstall(actor, a)
  expect([...paths]).toEqual([`${username}/mine/report/v1`])
  const token = await confirmation(install(b, second), 'mine')
  await install(b, second, token)
  await sync.run(await db.transaction(async tx => {
    await lockInstallCatalog(tx)
    return sync.planRemove(tx, location)
  }))
  expect(await rows()).toMatchObject([{ id: original!.id, package_id: null, source: 'repository' }])
  expect(await store.sources(actor, b)).toMatchObject({ files: second.files })
  expect([...paths]).toEqual([`${username}/upstream-second/report/v1`])
})

test('a managed uninstall reports committed removal even when Git cleanup must retry', async t => {
  const { db, sync, mine, git, paths, rows } = await managedFixture(t)
  const repository = new ManagedSkillRepository(db, sync)
  await mine()
  const expected = { expectedSource: 'mine' as const, expectedCommit: pin.commit }
  await expect(repository.uninstall(actor, 'report', undefined, { ...expected, expectedCommit: 'b'.repeat(40) }))
    .rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
  expect(await rows()).toHaveLength(1)
  git.removeInstalled.mockRejectedValueOnce(new Error('cleanup interrupted'))
  await expect(repository.uninstall(actor, 'report', undefined, expected)).resolves.toBeUndefined()
  expect(await rows()).toEqual([])
  expect(paths.size).toBe(1)
  await db.transaction(tx => makePendingInstallsDue(tx, 'skill'))
  expect(await sync.recover()).toMatchObject({ failed: 0 })
  expect(paths.size).toBe(0)
})

test('the prior work stays protected until cleanup following a cross-source replacement', async t => {
  const { a, install, git, mine, db, sync } = await managedFixture(t)
  const repository = new ManagedSkillRepository(db, sync)
  await mine()
  const token = await confirmation(install(a, first), 'mine')
  git.removeInstalled.mockRejectedValueOnce(new Error('cleanup interrupted'))
  await install(a, first, token)
  expect(await repository.usage(actor, 'report')).toMatchObject({ users: 0, pending: true })
  await db.transaction(tx => makePendingInstallsDue(tx, 'skill'))
  await sync.recover()
  expect(await repository.usage(actor, 'report')).toMatchObject({ users: 0, pending: false })
})

test('an interrupted replacement keeps the earlier files until a retry activates the new internal version', async t => {
  const { a, b, install, store, rows, git, sync, db, paths } = await fixture(t)
  await install(a, first)
  const [original] = await rows()
  const token = await confirmation(install(b, second), 'repository')
  git.ensureInstalled.mockRejectedValueOnce(new Error('Git unavailable'))
  await expect(install(b, second, token)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  expect(await rows()).toEqual([original])
  expect(await store.sources(actor, a)).toMatchObject({ files: first.files })
  expect(git.removeInstalled).not.toHaveBeenCalled()
  await db.transaction(tx => makePendingInstallsDue(tx, 'skill'))
  await sync.recover()
  expect(await rows()).toMatchObject([{ id: original!.id }])
  expect(await store.sources(actor, b)).toMatchObject({ files: second.files })
  expect([...paths]).toEqual([`${username}/upstream-second/report/v1`])
})

test('a later managed install supersedes a failed same-name repository operation and its retries', async t => {
  const { a, b, install, mine, sync, db, git, rows, paths } = await managedFixture(t)
  await install(a, first)
  const token = await confirmation(install(b, second), 'repository')
  git.ensureInstalled.mockRejectedValueOnce(new Error('Git unavailable'))
  await expect(install(b, second, token)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  await mine(await confirmation(mine(), 'repository'))
  await db.transaction(tx => makePendingInstallsDue(tx, 'skill'))
  await sync.recover()
  await expect(install(b, second, token)).rejects.toMatchObject({ status: 409 })
  expect(await rows()).toMatchObject([{ source: 'mine', package_id: location.skillKey }])
  expect([...paths]).toEqual([`${username}/mine/report/v1`])
})

test('an earlier queued external install cannot overwrite a newer same-name installation', async t => {
  const { a, b, store, install, git, rows, sync, db } = await fixture(t)
  git.read.mockRejectedValueOnce(new Error('offline'))
  await expect(install(a, first)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  await install(b, second)
  await db.transaction(tx => makePendingInstallsDue(tx, 'skill'))
  await sync.recover()
  expect(git.ensureInstalled).toHaveBeenCalledTimes(1)
  expect(await rows()).toHaveLength(1)
  expect(await store.sources(actor, b)).toMatchObject({ files: second.files })
})

test.for(['install', 'refresh'] as const)('choosing the old source via %s cancels a failed replacement', async (operation, t) => {
  const { a, b, install, store, rows, git, sync, db } = await fixture(t)
  await install(a, first)
  const before = await rows()
  const token = await confirmation(install(b, second), 'repository')
  git.ensureInstalled.mockRejectedValueOnce(new Error('offline'))
  await expect(install(b, second, token)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  await store[operation](actor, a)
  await db.transaction(tx => makePendingInstallsDue(tx, 'skill'))
  await sync.recover()
  expect(await rows()).toEqual(before)
})

test('refresh rejects a renamed internal skill without replacing either installed code', async t => {
  const { a, b, install, store, rows, publish } = await fixture(t, { codes: ['report', 'another'] })
  await install(a, first)
  await install(b, snapshot('another', 'other'))
  const before = await rows()
  await publish(a, snapshot('another', 'moved', 'f'.repeat(40)), 2)
  await expect(store.refresh(actor, a))
    .rejects.toMatchObject({ code: 'SKILL_INSTALL_CODE_CHANGED' })
  expect(await rows()).toEqual(before)
})

test('a confirmation cannot be used for a different content hash at the same Git commit', async t => {
  const { a, b, install, rows } = await fixture(t)
  await install(a, first)
  const before = await rows()
  const token = await confirmation(install(b, second), 'repository')
  const changedToken = await confirmation(install(b, snapshot('report', 'another directory'), token), 'repository')
  expect(changedToken).not.toEqual(token)
  expect(await rows()).toEqual(before)
})
