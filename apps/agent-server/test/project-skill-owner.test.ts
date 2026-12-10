import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { ProjectQueries } from '../src/adapters/persistence/projects.js'
import { projectSkillStorageOwner, requireProjectSkillStorageOwner } from '../src/adapters/persistence/project-skill-owner.js'

test('named projects restrict skill storage to their owner', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  const store = new Store(db)
  const owner = { userId: randomUUID(), workspaceId: randomUUID() }
  const member = { ...owner, userId: randomUUID() }
  for (const actor of [owner, member]) await store.ensureLocalActor(actor)
  for (const name of ['A', 'B']) {
    const project = await store.projectManagement.create(owner, randomUUID(), { name, description: 'project', icon: 'folder' })
    assert.equal(await db.transaction(tx => requireProjectSkillStorageOwner(tx, owner, project.id)), owner.userId)
    await assert.rejects(db.transaction(tx => requireProjectSkillStorageOwner(tx, member, project.id)), { code: 'FORBIDDEN' })
    assert.equal(await db.transaction(tx => projectSkillStorageOwner(tx, randomUUID(), project.id)), null)

    // Old imported projects can lack a stable directory owner, or carry a conflicting one.
    for (const directoryOwner of [null, member.userId]) {
      await db.transaction(tx => tx.run('UPDATE projects SET directory_owner_id = $2 WHERE id = $1', [project.id, directoryOwner]))
      assert.equal(await db.transaction(tx => projectSkillStorageOwner(tx, owner.workspaceId, project.id)), null)
      await assert.rejects(db.transaction(tx => requireProjectSkillStorageOwner(tx, owner, project.id)), { code: 'PROJECT_SKILL_OWNER_UNRESOLVED' })
    }
  }
})

test('project deletion records pending Git cleanup before marking the project removed and drains it after commit', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  const store = new Store(db)
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  await store.ensureLocalActor(actor)
  const project = await store.projectManagement.create(actor, randomUUID(), { name: 'Cleanup', description: 'project', icon: 'folder' })
  const events: string[] = []
  let failToRecord = true
  const projects = new ProjectQueries(db, {
    async removeProject(tx, workspaceId, projectId) {
      assert.equal(workspaceId, actor.workspaceId)
      assert.equal(projectId, project.id)
      assert.equal(await projectSkillStorageOwner(tx, workspaceId, projectId), actor.userId)
      if (failToRecord) throw new Error('Cannot record cleanup')
      events.push('queued')
      return ['operation']
    },
    async run(id) {
      assert.equal(id, 'operation')
      assert.equal(await db.transaction(tx => projectSkillStorageOwner(tx, actor.workspaceId, project.id)), null)
      events.push('attempted')
      throw new Error('Git retry pending')
    },
  })
  await assert.rejects(projects.remove(actor, project.id), /Cannot record cleanup/)
  assert.equal((await projects.detail(actor, project.id)).id, project.id)
  failToRecord = false
  await projects.remove(actor, project.id)
  await projects.remove(actor, project.id)
  assert.deepEqual(events, ['queued', 'attempted'])
})
