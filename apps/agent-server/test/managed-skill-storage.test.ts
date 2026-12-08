import assert from 'node:assert/strict'
import { test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { ServiceError } from '../src/service-error.js'

const author = { workspaceId: 'skills-workspace', userId: 'skill-author' }
const member = { workspaceId: author.workspaceId, userId: 'skill-member' }
const outsider = { workspaceId: 'other-skills', userId: member.userId }
const input = { id: 'meeting-notes', name: '会议纪要', summary: '整理会议纪要。' }
const draftOne = '1'.repeat(40)
const draftTwo = '2'.repeat(40)
const marketOne = '3'.repeat(40)
const marketTwo = '4'.repeat(40)
const trial = { scenario: '整理周会记录', result: '保留了负责人和截止时间。' }

function errorCode(code: string) {
  return (error: unknown) => error instanceof ServiceError && error.code === code
}

async function fixture(databaseUrl?: string) {
  const database = await openDatabase({ databaseUrl })
  const store = new Store(database)
  try {
    for (const actor of [author, member, outsider]) await store.ensureLocalActor(actor)
    await database.transaction(async tx => {
      await tx.run('UPDATE users SET display_name = $1 WHERE user_id = $2', ['陈 明', author.userId])
      await tx.run('UPDATE users SET display_name = $1 WHERE user_id = $2', ['陈 明 ', member.userId])
    })
  } catch (error) {
    await store.close()
    throw error
  }
  return { database, store, skills: new ManagedSkillRepository(database, 1) }
}

test('keeps a fixed author space and protects globally unique immutable skill IDs', async t => {
  const { store, skills } = await fixture()
  t.onTestFinished(() => store.close())

  const attempts = await Promise.allSettled([skills.create(author, input), skills.create(outsider, input)])
  assert.equal(attempts.filter(({ status }) => status === 'fulfilled').length, 1)
  const rejected = attempts.find(result => result.status === 'rejected')
  assert.ok(rejected?.status === 'rejected' && errorCode('SKILL_ID_TAKEN')(rejected.reason))

  const first = await skills.create(author, { ...input, id: 'weekly-notes' })
  const second = await skills.create(author, { ...input, id: 'daily-notes' })
  assert.equal(first.draftBranch, second.draftBranch)
  assert.equal(first.draftBranch, 'draft/01')
  assert.equal(first.draftPath, 'skills/skills-workspace/陈 明/weekly-notes')
  assert.equal(first.marketPath, 'skills/skills-workspace/weekly-notes')
  const otherOwner = await skills.create(member, { ...input, id: 'member-notes' })
  assert.equal(otherOwner.draftPath, 'skills/skills-workspace/陈 明-2/member-notes')
  await assert.rejects(skills.owned(member, 'weekly-notes'), errorCode('NOT_FOUND'))
  await assert.rejects(skills.owned(outsider, 'weekly-notes'), errorCode('NOT_FOUND'))
  await assert.rejects(skills.create(member, { ...input, id: 'weekly-notes' }), errorCode('SKILL_ID_TAKEN'))
  const renamed = await skills.update(author, 'weekly-notes', { name: '新周报名称', summary: first.summary })
  assert.equal(renamed.id, first.id)
  assert.equal(renamed.draftPath, first.draftPath)
  await skills.remove(author, 'weekly-notes')
  await assert.rejects(skills.create(outsider, { ...input, id: 'weekly-notes' }), errorCode('SKILL_ID_TAKEN'))
})

test('moves legacy author paths after Git succeeds and keeps the original path for pinned commits', async t => {
  const { database, store, skills } = await fixture()
  t.onTestFinished(() => store.close())
  const original = await skills.create(author, input)
  await skills.create(author, { ...input, id: 'archived' })
  await skills.remove(author, 'archived')
  const old = 'skills/skills-workspace/skill-author'
  const named = 'skills/skills-workspace/陈 明'
  await database.transaction(tx => tx.run('UPDATE managed_skill_spaces SET user_path = $1 WHERE workspace_id = $2 AND user_id = $3',
    [old, author.workspaceId, author.userId]))
  await assert.rejects(skills.migrateDraftSpaces(async () => { throw new Error('Git unavailable') }, author), /Git unavailable/)
  assert.equal((await skills.owned(author, input.id)).draftPath, old + '/' + input.id)
  let moved = 0
  await skills.migrateDraftSpaces(async (branch, from, to, ids) => {
    assert.equal(branch, original.draftBranch)
    assert.equal(from, old)
    assert.equal(to, named)
    assert.deepEqual(ids, ['archived', input.id])
    moved++
  }, author)
  await skills.migrateDraftSpaces(async () => { moved++ }, author)
  assert.equal(moved, 1)
  const migrated = await skills.owned(author, input.id)
  assert.equal(migrated.draftPath, named + '/' + input.id)
  assert.equal(migrated.legacyDraftPath, old + '/' + input.id)
})

for (const engine of ['pglite', 'sqlite'] as const) {
  test(`preserves released snapshots and installations across updates and unlisting on ${engine}`, async t => {
    const { store, skills } = await fixture(engine === 'sqlite' ? 'sqlite::memory:' : undefined)
    t.onTestFinished(() => store.close())
    await skills.create(author, input)
    await assert.rejects(skills.install(author, input.id, { source: 'mine', version: 1 }), errorCode('NOT_FOUND'))

    const v1 = await skills.createVersion(author, input.id, { commit: draftOne, ...trial })
    assert.equal(v1.version, 1)
    const privateInstallation = await skills.install(author, input.id, { source: 'mine', version: 1 })
    assert.equal(privateInstallation.commit, draftOne)
    assert.deepEqual((await skills.catalog(member, { limit: 20 })).items, [])
    await assert.rejects(skills.market(member, input.id), errorCode('NOT_FOUND'))

    const release1 = { version: 1, category: '办公', requestId: 'release1', commit: marketOne }
    await skills.publish(author, input.id, release1)
    assert.equal((await skills.market(member, input.id)).skill.name, input.name)
    assert.equal((await skills.install(member, input.id, { source: 'market', version: 1 })).commit, marketOne)
    await assert.rejects(skills.market(outsider, input.id), errorCode('NOT_FOUND'))

    await skills.update(author, input.id, { name: '会议纪要新版', summary: input.summary })
    assert.equal((await skills.market(member, input.id)).skill.name, input.name)
    await assert.rejects(skills.publish(author, input.id, { approval: { commit: draftTwo, ...trial },
      category: '办公', requestId: 'failed-release' }, async () => { throw new Error('mirror failed') }, async () => {}),
    /mirror failed/)
    assert.deepEqual(await skills.versions(author, input.id), [v1])
    assert.equal((await skills.market(member, input.id)).publication.version, 1)
    const v2 = await skills.createVersion(author, input.id, { commit: draftTwo, ...trial })
    assert.equal(v2.version, 2)
    const release2 = { ...release1, version: 2, requestId: 'release2', commit: marketTwo }
    await skills.publish(author, input.id, release2)
    assert.equal((await skills.market(member, input.id)).skill.name, '会议纪要新版')
    assert.equal((await skills.installation(member, input.id))?.commit, marketOne)
    await assert.rejects(skills.install(member, input.id, { source: 'market', version: 1 }), errorCode('SKILL_VERSION_CHANGED'))

    await skills.unlist(author, input.id)
    await skills.publish(author, input.id, release2)
    assert.deepEqual((await skills.catalog(member, { limit: 20 })).items, [])
    await assert.rejects(skills.install(member, input.id, { source: 'market', version: 2 }), errorCode('NOT_FOUND'))
    assert.equal((await skills.installation(member, input.id))?.commit, marketOne)
    assert.equal((await skills.installation(author, input.id))?.commit, draftOne)
    await skills.uninstall(member, input.id)
    assert.deepEqual(await skills.installations(member), [])
    const relisted = await skills.publish(author, input.id, { ...release1, requestId: 'relist-v1' })
    assert.equal(relisted.version, 1)
    assert.equal(relisted.status, 'published')
  })
}
