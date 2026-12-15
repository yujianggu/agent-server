import { insertOfficialMarketSources } from './official-market-fixture.js'
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { withAuditUser } from '../src/audit-actor.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { sharedDraftBranch } from '../src/modules/managed-skills/draft-branch.js'
import { createManagedSkillService } from '../src/modules/managed-skills/service.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { ServiceError } from '../src/service-error.js'

const author = { userId: 'skill-author' }
const member = { userId: 'skill-member' }
const outsider = { userId: 'skill-outsider' }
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
      await tx.run('UPDATE users SET display_name = $1, username = $2 WHERE user_id = $3', ['陈 明', 'chen.ming', author.userId])
      await tx.run('UPDATE users SET display_name = $1, username = $2 WHERE user_id = $3', ['陈 明 ', 'chen.ming-2', member.userId])
    })
  } catch (error) {
    await store.close()
    throw error
  }
  return { database, store, skills: new ManagedSkillRepository(database) }
}

test('separates same-name creators by login username and reserves immutable codes per author', async t => {
  const { store, skills } = await fixture()
  t.onTestFinished(() => store.close())

  const attempts = await Promise.allSettled([skills.create(author, input), skills.create(author, input)])
  assert.equal(attempts.filter(({ status }) => status === 'fulfilled').length, 1)
  const rejected = attempts.find(result => result.status === 'rejected')
  assert.ok(rejected?.status === 'rejected' && errorCode('SKILL_ID_TAKEN')(rejected.reason))

  const first = await skills.create(author, { ...input, id: 'weekly-notes' })
  const second = await skills.create(author, { ...input, id: 'daily-notes' })
  assert.equal(first.draftBranch, second.draftBranch)
  assert.equal(first.draftBranch, sharedDraftBranch)
  assert.equal(first.draftPath, 'skills/chen.ming/weekly-notes')
  assert.equal(first.marketPath, 'skills/weekly-notes')
  const otherOwner = await skills.create(member, { ...input, id: 'member-notes' })
  assert.equal(otherOwner.draftBranch, first.draftBranch)
  assert.equal(otherOwner.draftPath, 'skills/chen.ming-2/member-notes')
  await assert.rejects(skills.owned(member, 'weekly-notes'), errorCode('NOT_FOUND'))
  await assert.rejects(skills.owned(outsider, 'weekly-notes'), errorCode('NOT_FOUND'))
  const duplicate = await skills.create(member, { ...input, id: 'weekly-notes' })
  assert.equal(duplicate.draftPath, 'skills/chen.ming-2/weekly-notes')
  const renamed = await skills.update(author, 'weekly-notes', { name: '新周报名称', summary: first.summary })
  assert.equal(renamed.id, first.id)
  assert.equal(renamed.draftPath, first.draftPath)
  await skills.remove(author, 'weekly-notes', first.workId)
  const recreated = await skills.create(author, { ...input, id: 'weekly-notes' })
  assert.notEqual(recreated.workId, first.workId)
  assert.deepEqual(await skills.owned(member, 'weekly-notes'), duplicate)
})

test('keeps drafts and write access tied to the creator after a display name change', async t => {
  const { database, store, skills } = await fixture()
  t.onTestFinished(() => store.close())
  const original = await skills.create(author, input)
  await database.transaction(tx => tx.run('UPDATE users SET display_name = $1 WHERE user_id = $2',
    ['新显示名', author.userId]))
  const updated = { name: '更新的纪要', summary: input.summary }
  await assert.rejects(skills.update(member, input.id, updated), errorCode('NOT_FOUND'))
  await assert.rejects(skills.remove(member, input.id, original.workId), errorCode('NOT_FOUND'))
  await skills.update(author, input.id, updated)
  assert.deepEqual(await skills.mine(member), [])
  assert.deepEqual((await skills.mine(author)).map(skill => skill.id), [input.id])
  const owned = await skills.owned(author, input.id)
  assert.equal(owned.draftPath, original.draftPath)
  assert.equal(owned.draftPath, 'skills/chen.ming/meeting-notes')
  const creators = await database.transaction(tx => tx.rows(
    'SELECT created_by_user_id FROM managed_skills WHERE skill_code = $1', [input.id]))
  assert.deepEqual(creators, [{ created_by_user_id: author.userId }])
})

test('requires a configured official skill source before mirroring a publication', async t => {
  const { database, store, skills } = await fixture()
  t.onTestFinished(() => store.close())
  await skills.create(author, input)
  await skills.createVersion(author, input.id, { commit: draftOne, ...trial })
  await skills.install(author, input.id, { source: 'mine', version: 1 })
  let mirrors = 0
  const publish = () => skills.publish(author, input.id, { version: 1, categoryId: 'office', requestId: 'release1' },
    async () => { mirrors++; return marketOne })
  await assert.rejects(publish, { code: 'MARKET_OFFICIAL_SOURCE_UNCONFIGURED', status: 409 })
  assert.equal(mirrors, 0)
  assert.deepEqual(await database.transaction(tx => tx.rows('SELECT id FROM market_items')), [])
  await insertOfficialMarketSources(database)
  assert.equal((await publish()).status, 'published')
  assert.equal(mirrors, 1)
})

for (const engine of ['pglite', 'sqlite'] as const) {
  test(`isolates authors sharing a code and reserves it on first publication on ${engine}`, async t => {
    const { database, store, skills } = await fixture(engine === 'sqlite' ? 'sqlite::memory:' : undefined)
    t.onTestFinished(() => store.close())
    await insertOfficialMarketSources(database)
    const permanentId = '9007199254740993'
    await withAuditUser(author.userId, () => database.transaction(tx => tx.run(
      'INSERT INTO managed_skills (id, skill_code, name, summary) VALUES (CAST($1 AS BIGINT), $2, $3, $4)',
      [permanentId, input.id, input.name, input.summary])))
    const other = await skills.create(member, { ...input, name: '同代号的其他技能' })
    await skills.createVersion(author, input.id, { commit: draftOne, ...trial })
    await skills.createVersion(member, input.id, { commit: draftTwo, ...trial })
    assert.equal((await skills.version(member, input.id, 1)).commit, draftTwo)
    assert.deepEqual((await skills.versions(author, input.id)).map(v => v.commit), [draftOne])
    await skills.install(author, input.id, { source: 'mine', version: 1 })
    await skills.install(member, input.id, { source: 'mine', version: 1 })
    const release = { version: 1, categoryId: 'office', requestId: 'identical-id' }
    await skills.publish(author, input.id, { ...release, commit: marketOne })
    let mirrors = 0
    const publishOther = () => skills.publish(member, input.id, release, async () => { mirrors++; return marketTwo })
    await assert.rejects(publishOther(), { code: 'MARKET_SKILL_CODE_CONFLICT', status: 409 })
    assert.equal((await skills.market(member, input.id)).installation, null)
    assert.equal((await skills.catalog(member, { limit: 10 })).items[0]?.installation, null)
    assert.equal(await skills.publication(member, input.id), null)
    assert.equal(await skills.unlist(member, input.id), null)
    const target = { source: 'market' as const, version: 1 }
    const conflict: unknown = await skills.install(member, input.id, target).catch(error => error)
    assert.ok(conflict instanceof ServiceError && conflict.code === 'SKILL_INSTALL_REPLACEMENT_REQUIRED')
    const replacementToken = conflict.details?.skillReplacement?.replacementToken
    assert.ok(replacementToken)
    assert.equal((await skills.ownedInstallation(member, input.id))?.commit, draftTwo)
    const market = await skills.install(member, input.id, { ...target, replacementToken })
    const [stored] = await database.transaction(tx => tx.rows(`SELECT i.skill_id FROM managed_skill_installations i
      JOIN market_items m ON m.skill_id = i.skill_id WHERE i.user_id = $1 AND m.skill_code = $2`, [member.userId, input.id]))
    assert.equal(String(stored?.skill_id), permanentId)
    assert.equal(market.skill.name, input.name)
    assert.equal(market.commit, marketOne)
    assert.equal(await skills.ownedInstallation(member, input.id), null)
    assert.deepEqual(await skills.installation(member, input.id), market)
    await skills.unlist(author, input.id)
    await assert.rejects(publishOther(), { code: 'MARKET_SKILL_CODE_CONFLICT', status: 409 })
    assert.equal(mirrors, 0)
    await skills.remove(member, input.id, other.workId)
    assert.deepEqual(await skills.installation(member, input.id), market)
  })

  test(`preserves released snapshots and installations across updates and unlisting on ${engine}`, async t => {
    const { database, store, skills } = await fixture(engine === 'sqlite' ? 'sqlite::memory:' : undefined)
    await insertOfficialMarketSources(database)
    const officialCards = () => database.transaction(tx => tx.rows<{ id: string | number; title: string; request_id: string; status: string }>(
      `SELECT i.id, i.title, i.request_id, i.status FROM market_items i
       JOIN market_sources s ON s.source_code = i.source_code
       WHERE i.source_type = 'official' AND s.source_type = 'official' AND i.kind = 'skill'
         AND i.skill_code = $1 AND i.repo_path IS NULL AND i.repo_path_type IS NULL`,
      [input.id]))
    t.onTestFinished(() => store.close())
    await skills.create(author, input)
    await assert.rejects(skills.install(author, input.id, { source: 'mine', version: 1 }), errorCode('NOT_FOUND'))

    const v1 = await skills.createVersion(author, input.id, { commit: draftOne, ...trial })
    assert.equal(v1.version, 1)
    const release1 = { version: 1, categoryId: 'office', requestId: 'release1', commit: marketOne }
    await assert.rejects(skills.publish(author, input.id, release1), errorCode('SKILL_INSTALL_REQUIRED'))
    const privateInstallation = await skills.install(author, input.id, { source: 'mine', version: 1 })
    assert.equal(privateInstallation.commit, draftOne)
    assert.deepEqual((await skills.catalog(member, { limit: 20 })).items, [])
    await assert.rejects(skills.market(member, input.id), errorCode('NOT_FOUND'))

    await skills.publish(author, input.id, release1)
    const firstCards = await officialCards()
    const [card] = firstCards
    assert.ok(card)
    assert.deepEqual(firstCards, [{ id: card.id, title: input.name, request_id: 'release1', status: 'published' }])
    await skills.publish(author, input.id, { ...release1, requestId: 'release1-again' })
    assert.deepEqual(await officialCards(), firstCards)
    assert.equal((await skills.market(member, input.id)).skill.name, input.name)
    assert.equal((await skills.install(member, input.id, { source: 'market', version: 1 })).commit, marketOne)
    assert.equal((await skills.market(outsider, input.id)).installation, null)

    await skills.update(author, input.id, { name: '会议纪要新版', summary: input.summary })
    assert.equal((await skills.market(member, input.id)).skill.name, input.name)
    assert.equal((await skills.market(member, input.id)).publication.version, 1)
    const v2 = await skills.createVersion(author, input.id, { commit: draftTwo, ...trial })
    assert.equal(v2.version, 2)
    const release2 = { ...release1, version: 2, requestId: 'release2', commit: marketTwo }
    await assert.rejects(skills.publish(author, input.id, release2), errorCode('SKILL_INSTALL_REQUIRED'))
    await assert.rejects(skills.publish(author, input.id, { ...release1, requestId: 'stale-release' }), errorCode('SKILL_LATEST_VERSION_REQUIRED'))
    await skills.install(author, input.id, { source: 'mine', version: 2 })
    await skills.uninstall(author, input.id)
    await assert.rejects(skills.publish(author, input.id, { version: 2, categoryId: 'office', requestId: 'failed-release' },
      async () => { throw new Error('mirror failed') }), /mirror failed/)
    assert.equal((await skills.market(member, input.id)).publication.version, 1)
    await skills.publish(author, input.id, release2)
    const updatedCard = { id: card.id, title: '会议纪要新版', request_id: 'release2', status: 'published' }
    assert.deepEqual(await officialCards(), [updatedCard])
    assert.equal((await skills.market(member, input.id)).skill.name, '会议纪要新版')
    assert.equal((await skills.installation(member, input.id))?.commit, marketOne)
    await assert.rejects(skills.install(member, input.id, { source: 'market', version: 1 }), errorCode('SKILL_VERSION_CHANGED'))

    await skills.unlist(author, input.id)
    await skills.publish(author, input.id, release2)
    assert.deepEqual(await officialCards(), [{ ...updatedCard, status: 'unlisted' }])
    assert.deepEqual((await skills.catalog(member, { limit: 20 })).items, [])
    await assert.rejects(skills.install(member, input.id, { source: 'market', version: 2 }), errorCode('NOT_FOUND'))
    assert.equal((await skills.installation(member, input.id))?.commit, marketOne)
    assert.equal(await skills.installation(author, input.id), null)
    await skills.uninstall(member, input.id)
    assert.deepEqual(await skills.installations(member), [])
    await assert.rejects(skills.publish(author, input.id, { ...release1, requestId: 'relist-v1' }), errorCode('SKILL_LATEST_VERSION_REQUIRED'))
    const relisted = await skills.publish(author, input.id, { ...release2, requestId: 'relist-v2' })
    assert.equal(relisted.version, 2)
    assert.equal(relisted.status, 'published')
    assert.deepEqual(await officialCards(), [{ ...updatedCard, request_id: 'relist-v2' }])
  })
}

for (const databaseUrl of [undefined, 'sqlite::memory:']) {
  test(`isolates private project skill installations on ${databaseUrl ? 'sqlite' : 'pglite'}`, async t => {
    const { database, store, skills } = await fixture(databaseUrl)
    t.onTestFinished(() => store.close())
    await insertOfficialMarketSources(database)
    const { id: projectId } = await store.projectManagement.create(author, 'project-request', { name: '私有项目', icon: 'folder', description: '' })
    const personalId = (await store.personalProject(author)).id
    const item = await skills.create(author, input)
    assert.ok(item.workId)
    await skills.createVersion(author, input.id, { commit: draftOne, ...trial })
    await assert.rejects(skills.installations(member, projectId), errorCode('FORBIDDEN'))
    await assert.rejects(skills.installations(author, personalId), errorCode('FORBIDDEN'))
    await assert.rejects(skills.install(member, input.id, { source: 'mine', version: 1 }, undefined, projectId), errorCode('FORBIDDEN'))
    const install = await skills.install(author, input.id, { source: 'mine', version: 1 }, undefined, projectId)
    assert.equal(install.projectId, projectId)
    assert.deepEqual(await skills.installations(author, projectId), [install])
    assert.deepEqual(await skills.projectInstallations(author), [{ ...install, projectName: '私有项目' }])
    assert.deepEqual(await skills.projectInstallations(member), [])
    assert.deepEqual(await skills.installations(author), [])
    await assert.rejects(skills.remove(author, input.id, item.workId), errorCode('SKILL_STILL_INSTALLED'))

    await skills.publish(author, input.id, { version: 1, categoryId: 'office', requestId: 'r1', commit: marketOne })
    assert.deepEqual((await skills.catalog(author, { limit: 10, projectId })).items[0]?.installation, install)
    await assert.rejects(skills.catalog(member, { limit: 10, projectId }), errorCode('FORBIDDEN'))
    assert.equal((await skills.catalog(member, { limit: 10 })).items[0]?.installation, null)
    await skills.install(member, input.id, { source: 'market', version: 1 })
    const storedScopes = () => database.transaction(async tx => {
      const rows = await tx.rows(`SELECT scope_type, user_id, project_id, source_commit
        FROM managed_skill_installations WHERE skill_code = $1 ORDER BY scope_type`, [input.id])
      return rows.map(row => ({ ...row, project_id: row.project_id === null ? null : String(row.project_id) }))
    })
    const personalRow = { scope_type: 'user', user_id: member.userId, project_id: null, source_commit: marketOne }
    assert.deepEqual(await storedScopes(), [
      { scope_type: 'project', user_id: null, project_id: projectId, source_commit: draftOne },
      personalRow,
    ])
    await skills.unlist(author, input.id)
    assert.equal((await skills.installation(author, input.id, projectId))?.commit, draftOne)
    await assert.rejects(skills.installation(member, input.id, projectId), errorCode('FORBIDDEN'))
    await assert.rejects(skills.uninstall(member, input.id, projectId), errorCode('FORBIDDEN'))
    await skills.uninstall(author, input.id, projectId)
    assert.deepEqual(await skills.installations(author, projectId), [])
    assert.equal((await skills.installation(member, input.id))?.commit, marketOne)
    await skills.install(author, input.id, { source: 'mine', version: 1 }, undefined, projectId)
    await store.projectManagement.remove(author, projectId)
    assert.deepEqual(await skills.projectInstallations(author), [])
    await assert.rejects(skills.installations(author, projectId), errorCode('FORBIDDEN'))
    assert.deepEqual(await storedScopes(), [personalRow])
    await skills.uninstall(member, input.id)
    await assert.rejects(skills.remove(author, input.id, item.workId), errorCode('SKILL_HAS_PUBLICATION_HISTORY'))
    // Removing the project queued Git cleanup, which this storage-only fixture has not processed.
    assert.deepEqual(await skills.usage(author, input.id), { users: 0, projects: 0, pending: true })
    await assert.rejects(skills.archive(author, input.id, item.workId), errorCode('SKILL_SYNC_PENDING'))
  })
}

test('rechecks project owner access before returning an installed author snapshot read from Git', async t => {
  const { database, store, skills } = await fixture()
  t.onTestFinished(() => store.close())
  const { id: projectId } = await store.projectManagement.create(author, 'revocation-test', { name: '撤权测试', icon: 'folder', description: '' })
  const item = await skills.create(author, input)
  await skills.createVersion(author, item.id, { commit: draftOne, ...trial })
  await skills.install(author, item.id, { source: 'mine', version: 1 }, undefined, projectId)
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected Git write or archive') }
  const service = createManagedSkillService({ repository: skills, git: {
    write: unexpected, publish: unexpected, archive: unexpected, removeDraft: unexpected,
    async read(branch, path, commit) {
      assert.equal(branch, item.draftBranch)
      assert.equal(path, item.draftPath)
      assert.equal(commit, draftOne)
      await database.transaction(tx => tx.run('UPDATE users SET active = false WHERE user_id = $1',
        [author.userId]))
      return { commit: draftOne, directories: [], files: [] }
    },
  } })
  await assert.rejects(service.sources(author, item.id, 'installed', 1, projectId), errorCode('FORBIDDEN'))
  const [membership] = await database.transaction(tx => tx.rows<{ active: boolean }>(
    'SELECT active FROM users WHERE user_id = $1', [author.userId]))
  assert.equal(membership?.active, false)
})
