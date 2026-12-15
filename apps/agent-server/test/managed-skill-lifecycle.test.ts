import { isBuiltin } from 'node:module'
import { expect, test, vi, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { finishGitOperation, insertGitOperation } from '../src/adapters/persistence/skill-install-git-operations.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { insertOfficialMarketSources } from './official-market-fixture.js'

const author = { userId: 'author' }
const member = { userId: 'member' }
const code = 'lifecycle'
const input = { id: code, name: 'Draft', summary: 'Summary' }
const draft = 'a'.repeat(40)
const market = 'b'.repeat(40)
const approval = { commit: draft, scenario: 'test scenario', result: 'passed' }
const version = { source: 'mine', version: 1 } as const
const publication = { version: 1, categoryId: 'office', requestId: 'first', commit: market }
const engines = [undefined, ...(isBuiltin('node:sqlite') ? ['sqlite::memory:'] : [])]

async function fixture(t: TestContext, databaseUrl?: string) {
  const database = await openDatabase({ databaseUrl })
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  for (const actor of [author, member]) await store.ensureLocalActor(actor)
  const skills = new ManagedSkillRepository(database)
  const item = await skills.create(author, input)
  const workId = item.workId!
  expect(workId).toMatch(/^[1-9][0-9]*$/)
  return { database, skills, item, workId, store }
}

test.for(engines)('retries a failed deletion and rejects stale writes after reusing a code (%s)', async (engine, t) => {
  const { skills, item, workId, database } = await fixture(t, engine)
  await expect(skills.remove(author, code)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(skills.archive(author, code, workId)).rejects.toMatchObject({ code: 'SKILL_NEVER_PUBLISHED' })
  expect(await skills.needsDraftCleanup(author, code, workId)).toBe(false)
  await skills.withDraftWrite(author, code, workId, async () => ({ commit: draft }))
  const saved = await skills.withDraftWrite(author, code, workId, async () => ({ commit: market, extra: true }))
  expect(saved.extra).toBe(true)
  await skills.createVersion(author, code, approval)
  const cleanup = vi.fn(async () => {}).mockRejectedValueOnce(new Error('offline'))
  await expect(skills.remove(author, code, workId, cleanup)).rejects.toThrow('offline')
  expect(cleanup).toHaveBeenCalledWith(item, market)
  expect(await skills.needsDraftCleanup(author, code, workId)).toBe(true)
  expect(await skills.mine(author)).toMatchObject([{ id: code, workId, deleting: true }])
  await expect(skills.update(author, code, input, workId)).rejects.toMatchObject({ code: 'SKILL_DELETING' })
  await expect(skills.install(author, code, version)).rejects.toMatchObject({ code: 'SKILL_DELETING' })
  await expect(skills.create(author, input)).rejects.toMatchObject({ code: 'SKILL_ID_TAKEN' })
  await skills.remove(author, code, workId, cleanup)
  expect(cleanup).toHaveBeenCalledTimes(2)
  expect(await database.transaction(tx => tx.rows('SELECT id FROM managed_skill_installable_versions'))).toEqual([])
  const next = await skills.create(author, input)
  expect(next.workId).not.toBe(workId)
  const stale = { code: 'SKILL_WORK_CHANGED' }
  await expect(skills.remove(author, code, workId, cleanup)).rejects.toMatchObject(stale)
  await expect(skills.needsDraftCleanup(author, code, workId)).rejects.toMatchObject(stale)
  await expect(skills.createVersion(author, code, approval, workId)).rejects.toMatchObject(stale)
  await expect(skills.update(author, code, input, workId)).rejects.toMatchObject(stale)
  await expect(skills.unlist(author, code, workId)).rejects.toMatchObject(stale)
  await expect(skills.install(author, code, version, undefined, undefined, workId)).rejects.toMatchObject(stale)
  await insertOfficialMarketSources(database)
  const mirror = vi.fn(async () => market)
  await expect(skills.publish(author, code, publication, mirror, workId)).rejects.toMatchObject(stale)
  expect(mirror).not.toHaveBeenCalled()
  await expect(skills.archive(author, code, workId)).rejects.toMatchObject(stale)
  await expect(skills.restore(author, code, workId)).rejects.toMatchObject(stale)
  const write = vi.fn(async () => ({ commit: draft }))
  await expect(skills.withDraftWrite(author, code, workId, write)).rejects.toMatchObject(stale)
  expect(write).not.toHaveBeenCalled()
  expect(cleanup).toHaveBeenCalledTimes(2)
})

test.for(engines)('archived releases retain installed sources, code and identity without accepting new installs (%s)', async (engine, t) => {
  const { database, skills, item, workId, store } = await fixture(t, engine)
  await insertOfficialMarketSources(database)
  const project = await store.projectManagement.create(author, 'request', { name: 'Project', description: '', icon: 'folder' })
  await skills.createVersion(author, code, approval)
  await skills.install(author, code, version)
  await skills.install(author, code, version, undefined, project.id)
  await skills.publish(author, code, publication)
  await skills.install(member, code, { ...version, source: 'market' })
  expect(await skills.usage(author, code)).toEqual({ users: 2, projects: 1, pending: false })
  await expect(skills.usage(member, code)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(skills.archive(author, code, workId)).rejects.toMatchObject({ code: 'SKILL_STILL_PUBLISHED' })
  await skills.unlist(author, code)
  await skills.archive(author, code, workId)
  expect(await skills.mine(author)).toEqual([])
  expect(await skills.mine(author, true)).toMatchObject([{ id: code, workId }])
  await expect(skills.create(author, input)).rejects.toMatchObject({ code: 'SKILL_ID_TAKEN' })
  await expect(skills.install(author, code, version)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await skills.installedSource(author, code)).toMatchObject({ path: item.draftPath, commit: draft })
  expect(await skills.installedSource(author, code, project.id)).toMatchObject({ path: item.draftPath, commit: draft })
  expect(await skills.installedSource(member, code)).toMatchObject({ path: item.marketPath, commit: market })
  await skills.uninstall(author, code)
  await skills.uninstall(author, code, project.id)
  await skills.uninstall(member, code)
  await skills.restore(author, code, workId)
  expect(await skills.owned(author, code)).toEqual(item)
  expect(await skills.publication(author, code)).toMatchObject({ status: 'unlisted' })
  expect(await skills.usage(author, code)).toEqual({ users: 0, projects: 0, pending: false })
  await expect(skills.remove(author, code, workId)).rejects.toMatchObject({ code: 'SKILL_HAS_PUBLICATION_HISTORY' })
})

test.for(engines)('pending path references protect only the exact managed work across layouts (%s)', async (engine, t) => {
  const { database, skills, workId } = await fixture(t, engine)
  const other = await skills.create(member, input)
  for (const { oldPath, targetPath, matches } of [
    { oldPath: `users/author/${workId}/v1/${workId}`, matches: true },
    { oldPath: `users/a.b/${workId}/v2/${workId}`, matches: true },
    { oldPath: `a.b/mine/${code}--${workId}/v1`, matches: true },
    { targetPath: `a.b/official/${code}--${workId}/v12`, matches: true },
    { oldPath: `a.b/official/${code}--${workId}0/v1`, matches: false },
    { oldPath: `a.b/mine/${code}--9${workId}/v1`, matches: false },
    { oldPath: `a.b/repo-example/${code}--${workId}/sha-${draft}`, matches: false },
  ]) {
    const id = await database.transaction(tx => insertGitOperation(tx, {
      ownerUserId: author.userId, scopeType: 'user', scopeId: author.userId, skillKey: 'repo_10',
      kind: targetPath ? 'install' : 'cleanup', source: 'repository', sourceCommit: targetPath ? draft : null,
      versionNumber: null, releaseRequestId: null, oldPath: oldPath ?? null, targetPath: targetPath ?? null, payload: {},
    }))
    expect((await skills.usage(author, code)).pending, oldPath ?? targetPath).toBe(matches)
    if (matches) await expect(skills.remove(author, code, workId)).rejects.toMatchObject({ code: 'SKILL_SYNC_PENDING' })
    expect((await skills.usage(member, code)).pending).toBe(false)
    await database.transaction(tx => finishGitOperation(tx, id))
  }
  await skills.remove(member, code, other.workId)
  await skills.remove(author, code, workId)
})

test('an initialization between preflight and deletion cannot bypass cleanup', async t => {
  const { skills, workId } = await fixture(t)
  expect(await skills.needsDraftCleanup(author, code, workId)).toBe(false)
  await expect(skills.withDraftWrite(author, code, workId, async () => ({ commit: '' })))
    .rejects.toMatchObject({ code: 'SKILL_SOURCE_INVALID' })
  expect(await skills.needsDraftCleanup(author, code, workId)).toBe(true)
  const write = () => skills.withDraftWrite(author, code, workId, async () => ({ commit: draft }))
  await write()
  await write()
  await expect(skills.remove(author, code, workId)).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE' })
  await expect(skills.restore(author, code, workId)).rejects.toMatchObject({ code: 'SKILL_DELETING' })
  await expect(write()).rejects.toMatchObject({ code: 'SKILL_DELETING' })
  const cleanup = vi.fn(async () => {})
  await skills.remove(author, code, workId, cleanup)
  expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({ workId }), draft)
  expect(await skills.mine(author)).toEqual([])
})
