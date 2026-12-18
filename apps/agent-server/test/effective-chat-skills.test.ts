import { isBuiltin } from 'node:module'
import { expect, test, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { withAuditUser } from '../src/audit-actor.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { seedAdminSkillInstallations } from './admin-skill-installations-fixture.js'
import { insertOfficialMarketSources } from './official-market-fixture.js'

const owner = { userId: 'owner' }
const other = { userId: 'other' }
const project = '9007199254740993'
const skillCode = 'report-tools'
const personal = { skillCode, source: 'mine', version: 2, skillId: '123', sourceCommit: 'a'.repeat(40) }
const external = { skillCode, source: 'repository', version: 3, repositoryItemId: '321', sourceCommit: 'b'.repeat(40) }

async function fixture(t: TestContext, databaseUrl?: string) {
  const database = await openDatabase({ databaseUrl })
  t.onTestFinished(() => database.close())
  const store = new Store(database)
  await store.ensureLocalActor(owner)
  await store.ensureLocalActor(other)
  await withAuditUser(owner.userId, () => seedAdminSkillInstallations(database, owner.userId))
  const skills = new ManagedSkillRepository(database)
  return { database, skills, store }
}

const engines = [undefined, ...(isBuiltin('node:sqlite') ? ['sqlite::memory:'] : [])]
test.for(engines)('selects only authorized chat pins without exposing internal fields in effective installations (%s)', async (url, t) => {
  const { database, skills } = await fixture(t, url)
  await database.transaction(tx => tx.run(`INSERT INTO managed_package_installations
    (package_kind, package_code, scope_type, source, installed_at, installation_metadata)
    VALUES ('skill', 'built-in', 'system', 'system', now(), $1::jsonb)`, [JSON.stringify({ title: 'System', summary: 'Built-in' })]))
  const plugins = new ManagedPluginRepository(database)
  await plugins.create(owner, { id: 'only-plugin', name: 'Example', summary: 'Not an independent skill' })
  await plugins.createVersion(owner, 'only-plugin', { commit: 'e'.repeat(40), packageVersion: '1.0.0', packageDigest: 'f'.repeat(64) })
  await plugins.install(owner, 'only-plugin', { source: 'mine', version: 1 })
  expect(await skills.effectiveChatSkills(owner)).toEqual([personal])
  expect(await skills.effectiveChatSkills(owner, project)).toEqual([{ ...external, contentHash: 'd'.repeat(64) }])
  expect(await skills.effectiveChatSkills(other)).toEqual([])
  await expect(skills.effectiveChatSkills(other, project)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const system = { scope: 'system', source: 'system', skillCode: 'built-in' }
  expect(await skills.effectiveInstallations(owner)).toEqual({ items: [
    system, { scope: 'user', skillCode, source: 'mine', version: 2, commit: personal.sourceCommit },
  ] })
  expect(await skills.effectiveInstallations(owner, project)).toEqual({ items: [
    system, { scope: 'project', projectId: project, skillCode, source: 'repository', itemId: '321', version: 3, commit: external.sourceCommit },
  ] })
  await database.transaction(tx => tx.run(
    "DELETE FROM managed_package_installations WHERE package_kind='skill' AND project_id=CAST($1 AS BIGINT)", [project]))
  expect(await skills.effectiveChatSkills(owner, project)).toEqual([personal])
})

test('returns the pinned market work identity and version independently of its author', async t => {
  const { database, skills } = await fixture(t)
  await insertOfficialMarketSources(database)
  await skills.install(owner, skillCode, { source: 'mine', version: 3 })
  const commit = 'f'.repeat(40)
  await skills.publish(owner, skillCode, { version: 3, categoryId: 'office', requestId: 'release', commit })
  await skills.install(other, skillCode, { source: 'market', version: 3 })
  await skills.unlist(owner, skillCode)
  expect(await skills.effectiveChatSkills(other)).toEqual([
    { skillCode, source: 'market', skillId: '123', version: 3, sourceCommit: commit },
  ])
})

test('uses only valid pinned content hashes and fails closed for a malformed commit', async t => {
  const { database, skills } = await fixture(t)
  await database.transaction(tx => tx.run(`UPDATE managed_package_installations
    SET installation_metadata=$1::jsonb WHERE package_kind='skill' AND source='repository'`, [JSON.stringify({ contentHash: 'bad' })]))
  expect(await skills.effectiveChatSkills(owner, project)).toEqual([external])
  await database.transaction(tx => tx.run(
    "UPDATE managed_package_installations SET source_commit=$1 WHERE package_kind='skill' AND source='mine'", ['x'.repeat(40)]))
  await expect(skills.effectiveChatSkills(owner)).rejects.toMatchObject({ code: 'SKILL_SOURCE_INVALID' })
})

test('blocks disabled owners, removed projects and explicit personal project ids', async t => {
  const { database, skills, store } = await fixture(t)
  const personalId = (await store.personalProject(owner)).id
  await expect(skills.effectiveChatSkills(owner, personalId)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await store.projectManagement.remove(owner, project)
  await expect(skills.effectiveChatSkills(owner, project)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await database.transaction(tx => tx.run('UPDATE users SET active=FALSE WHERE user_id=$1', [owner.userId]))
  await expect(skills.effectiveChatSkills(owner)).rejects.toMatchObject({ code: 'FORBIDDEN' })
})
