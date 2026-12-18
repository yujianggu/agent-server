import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type TestContext } from 'vitest'
import { openDatabase, type Database } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { codexSkillLocation } from '../src/adapters/providers/codex/skill-location.js'
import { withAuditUser } from '../src/audit-actor.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { currentSkillToken, markSkillChange, markSystemSkillChange } from '../src/modules/managed-skills/resource-changes.js'
import { SkillChangeMarker } from '../src/modules/managed-skills/skill-change-marker.js'
import { SkillChangeResolver } from '../src/modules/managed-skills/skill-change-resolver.js'
import { seedAdminSkillInstallations } from './admin-skill-installations-fixture.js'

const metadata = {
  revision: randomUUID(), title: 'Reports', summary: 'Reports', itemId: '321', sourceCode: 'reports',
  sourceName: 'Reports', sourceType: 'repository', version: 1, commit: 'c'.repeat(40), contentHash: 'f'.repeat(64),
}
const owner = { userId: 'owner' }
const newUser = { userId: 'new-user' }
const code = 'report-tools'
const projectId = '9007199254740993'

async function installSystem(db: Database, update: Record<string, unknown> = {}) {
  const record = { ...metadata, revision: randomUUID(), ...update }
  await db.transaction(async tx => {
    await tx.run("DELETE FROM managed_package_installations WHERE package_kind='skill' AND scope_type='system'")
    await tx.run(`INSERT INTO managed_package_installations
      (package_kind, package_code, scope_type, source, installed_at, installation_metadata)
      VALUES ('skill', $1, 'system', 'system', now(), $2::jsonb)`, [code, record])
    await markSystemSkillChange(tx)
  })
  return record.revision
}

async function fixture(t: TestContext, databaseUrl?: string) {
  const db = await openDatabase({ databaseUrl })
  const root = await mkdtemp(join(tmpdir(), 'system-chat-skills-'))
  t.onTestFinished(async () => {
    await db.close()
    await rm(root, { recursive: true, force: true })
  })
  const store = new Store(db)
  await store.ensureLocalActor(owner)
  await db.transaction(tx => tx.run("UPDATE users SET platform_role='admin' WHERE user_id=$1", [owner.userId]))
  const revision = await installSystem(db)
  await store.ensureLocalActor(newUser)
  const skills = new ManagedSkillRepository(db)
  return { db, store, root, skills, revision }
}

const engines = [undefined, ...(isBuiltin('node:sqlite') ? ['sqlite::memory:'] : [])]
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

test.for(engines)('shared chat sources stay independent of personal and project selections (%s)', async (url, t) => {
  const { db, skills } = await fixture(t, url)
  await withAuditUser(owner.userId, () => seedAdminSkillInstallations(db, owner.userId))
  expect(await skills.effectiveChatSkills(owner, projectId)).toMatchObject([{ source: 'repository', version: 3 }])
  expect(await skills.effectiveChatSkills(owner)).toMatchObject([{ source: 'mine', version: 2 }])
  const systemPin = { skillCode: code, source: 'repository', repositoryItemId: '321', version: 1,
    sourceCommit: metadata.commit, contentHash: metadata.contentHash }
  const shared = [{ reference: systemPin, systemPath: '_system/321/report-tools/v1' }]
  expect(await skills.systemChatSkillSources(owner)).toEqual(shared)
  expect(await skills.systemChatSkillSources(newUser)).toEqual(shared)
  expect(await skills.effectiveChatSkills(newUser)).toEqual([])
  await db.transaction(tx => tx.run("DELETE FROM managed_package_installations WHERE package_kind='skill' AND scope_type <> 'system'"))
  expect(await skills.effectiveChatSkills(owner, projectId)).toEqual([])
  await installSystem(db, { sourceType: 'official', skillId: '123', itemId: '456', sourceCode: 'official-skill', pathLayout: 'source' })
  expect(await skills.systemChatSkillSources(owner)).toEqual([{ systemPath: '_system/official-skill/report-tools/v1',
    reference: { skillCode: code, source: 'market', skillId: '123', version: 1,
      sourceCommit: metadata.commit, contentHash: metadata.contentHash } }])
  await installSystem(db, { contentHash: 'invalid' })
  await expect(skills.systemChatSkillSources(owner)).rejects.toMatchObject({ code: 'SKILL_SOURCE_INVALID' })
})

test.for(engines)('claims and dispatch check independent user and system tokens (%s)', async (url, t) => {
  const { db, store, root, skills } = await fixture(t, url)
  const marker = new SkillChangeMarker(db)
  const dir = join(root, 'personal')
  await mkdir(dir)
  const location = codexSkillLocation(dir)
  const scope = { ...newUser, projectKind: 'personal' as const, projectId: (await store.personalProject(newUser)).id }
  const resolver = new SkillChangeResolver(db, skills)
  const claim = async (key: string) => {
    await store.submit(newUser, key, { text: 'Hello', providerId: 'codex' })
    return (await store.claim('worker', 60_000))!
  }
  const first = await claim('first')
  expect(first.skillChangeToken).toBeNull()
  expect(first.systemSkillChangeToken).toMatch(uuid)
  expect(await resolver.inspect(scope, null, null)).toBeUndefined()

  const revision = await installSystem(db, { version: 2, commit: 'd'.repeat(40) })
  await expect(store.beginDispatch(first, [], [], null, first.systemSkillChangeToken))
    .rejects.toMatchObject({ code: 'SKILL_SELECTION_CHANGED' })
  const second = await claim('second')
  expect(second.skillChangeToken).toBeNull()
  expect(second.systemSkillChangeToken).toMatch(uuid)
  expect(second.systemSkillChangeToken).not.toBe(first.systemSkillChangeToken)
  expect(await marker.check(location, null)).toBe(false)

  await db.transaction(tx => markSkillChange(tx, newUser.userId))
  await expect(store.beginDispatch(second, [], [], null, second.systemSkillChangeToken))
    .rejects.toMatchObject({ code: 'SKILL_SELECTION_CHANGED' })
  const personal = await claim('personal')
  const token = personal.skillChangeToken!
  expect(token).toMatch(uuid)
  expect(personal.systemSkillChangeToken).toBe(second.systemSkillChangeToken)
  expect(await marker.acknowledge(location, scope.userId, token)).toBe(true)

  await store.systemSkills.remove(owner, { skillCode: code, expectedRevision: revision })
  await expect(store.beginDispatch(personal, [], [], token, personal.systemSkillChangeToken))
    .rejects.toMatchObject({ code: 'SKILL_SELECTION_CHANGED' })
  const removed = await claim('removed')
  expect(removed.skillChangeToken).toBe(token)
  expect(removed.systemSkillChangeToken).toMatch(uuid)
  expect(removed.systemSkillChangeToken).not.toBe(personal.systemSkillChangeToken)
  expect(await skills.systemChatSkillSources(newUser)).toEqual([])
  expect(await marker.check(location, token)).toBe(false)
  expect(await marker.acknowledge(location, scope.userId, token)).toBe(true)
})

test.for(engines)('the last uninstall invalidates both old and empty system selections, while user selection stays valid (%s)', async (url, t) => {
  const { db, store, revision, skills } = await fixture(t, url)
  const systemToken = () => db.transaction(tx => currentSkillToken(tx, '_system'))
  const initial = await systemToken()
  expect(initial).toMatch(uuid)
  expect(await skills.systemChatSkillSources(newUser, initial)).toHaveLength(1)
  await store.systemSkills.remove(owner, { skillCode: code, expectedRevision: revision })
  const removed = await systemToken()
  expect(removed).toMatch(uuid)
  expect(removed).not.toBe(initial)
  for (const stale of [null, initial]) {
    await expect(skills.systemChatSkillSources(newUser, stale)).rejects.toMatchObject({ code: 'SKILL_SELECTION_CHANGED' })
  }
  expect(await skills.systemChatSkillSources(newUser, removed)).toEqual([])
  expect(await skills.effectiveChatSkills(newUser, undefined, null)).toEqual([])
  await store.submit(newUser, 'removed', { text: 'Hello', providerId: 'codex' })
  const job = (await store.claim('worker', 60_000))!
  expect(job.skillChangeToken).toBeNull()
  expect(job.systemSkillChangeToken).toBe(removed)
  await expect(store.beginDispatch(job, [], [], null, null)).rejects.toMatchObject({ code: 'SKILL_SELECTION_CHANGED' })
})
