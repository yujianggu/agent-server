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
import { markSkillChange } from '../src/modules/managed-skills/resource-changes.js'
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
    await tx.run("DELETE FROM managed_skill_installations WHERE scope_type='system'")
    await tx.run(`INSERT INTO managed_skill_installations
      (skill_code, scope_type, source, installed_at, installation_metadata)
      VALUES ($1, 'system', 'system', now(), $2::jsonb)`, [code, record])
  })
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
  await installSystem(db)
  await store.ensureLocalActor(newUser)
  const skills = new ManagedSkillRepository(db)
  return { db, store, root, skills }
}

const engines = [undefined, ...(isBuiltin('node:sqlite') ? ['sqlite::memory:'] : [])]
test.for(engines)('chat uses only pinned system versions below personal and project overrides (%s)', async (url, t) => {
  const { db, skills } = await fixture(t, url)
  await withAuditUser(owner.userId, () => seedAdminSkillInstallations(db, owner.userId))
  expect(await skills.effectiveChatSkills(owner, projectId)).toMatchObject([{ source: 'repository', version: 3 }])
  expect(await skills.effectiveChatSkills(owner)).toMatchObject([{ source: 'mine', version: 2 }])
  const systemPin = { skillCode: code, source: 'repository', repositoryItemId: '321', version: 1,
    sourceCommit: metadata.commit, contentHash: metadata.contentHash }
  expect(await skills.effectiveChatSkills(newUser)).toEqual([systemPin])
  await db.transaction(tx => tx.run("DELETE FROM managed_skill_installations WHERE scope_type <> 'system'"))
  expect(await skills.effectiveChatSkills(owner, projectId)).toEqual([systemPin])
  await installSystem(db, { sourceType: 'official', skillId: '123', itemId: '456', sourceCode: 'official-skill' })
  expect(await skills.effectiveChatSkills(owner)).toEqual([{ skillCode: code, source: 'market', skillId: '123', version: 1,
    sourceCommit: metadata.commit, contentHash: metadata.contentHash }])
  await installSystem(db, { contentHash: 'invalid' })
  await expect(skills.effectiveChatSkills(owner)).rejects.toMatchObject({ code: 'SKILL_SOURCE_INVALID' })
})

test.for(engines)('claims reflect shared changes for new users and fence stale dispatch and confirmations (%s)', async (url, t) => {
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
  const initial = first.skillChangeToken!
  expect(initial).toMatch(/^[a-f0-9]{64}$/)
  expect((await resolver.inspect(scope, null, initial))?.add).toMatchObject([{ skillCode: code, version: 1 }])
  expect(await marker.acknowledge(location, scope.userId, initial)).toBe(true)

  await installSystem(db, { version: 2, commit: 'd'.repeat(40) })
  await expect(store.beginDispatch(first, [], [], initial)).rejects.toMatchObject({ code: 'SKILL_SELECTION_CHANGED' })
  expect(await marker.acknowledge(location, scope.userId, initial)).toBe(false)
  const upgraded = (await claim('second')).skillChangeToken!
  expect(await marker.check(location, upgraded)).toBe(true)
  expect((await resolver.inspect(scope, null, upgraded))?.add).toMatchObject([{ skillCode: code, version: 2 }])
  expect(await marker.acknowledge(location, scope.userId, upgraded)).toBe(true)

  await db.transaction(tx => markSkillChange(tx, newUser.userId))
  const combined = (await claim('personal')).skillChangeToken!
  expect(combined).not.toEqual(upgraded)
  expect(await marker.acknowledge(location, scope.userId, combined)).toBe(true)
  await db.transaction(tx => tx.run("DELETE FROM managed_skill_installations WHERE scope_type='system'"))
  expect(await marker.acknowledge(location, scope.userId, combined)).toBe(false)
  const restored = (await claim('removed')).skillChangeToken!
  expect(restored).toMatch(/^[a-f0-9-]{36}$/)
  expect(await marker.check(location, restored)).toBe(true)
  expect(await marker.acknowledge(location, scope.userId, restored)).toBe(true)
})

test('a transient system install cannot be selected under the previous token even if removal would restore it', async t => {
  const { db, skills, root, store } = await fixture(t)
  const scope = { ...newUser, projectKind: 'personal' as const, projectId: (await store.personalProject(newUser)).id }
  const source = {
    async pin() { throw new Error('unexpected checkout') },
    async acquire() { throw new Error('unexpected source acquisition') },
  }
  const resolver = new SkillChangeResolver(db, skills, { root, source })
  const current = resolver.forTurn(scope, null)!
  const location = codexSkillLocation(root)
  await expect(current.resolve(location, null, AbortSignal.timeout(5000))).rejects.toMatchObject({ code: 'SKILL_SELECTION_CHANGED' })
  await db.transaction(tx => tx.run("DELETE FROM managed_skill_installations WHERE scope_type='system'"))
  expect(await current.current()).toBeNull()
  const resolved = await current.resolve(location, null, AbortSignal.timeout(5000))
  expect(resolved.expected).toEqual([])
  resolved.release()
})
