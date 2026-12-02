import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { test } from 'vitest'
import { createAttachmentService } from '../src/adapters/attachments/text-files.js'
import { openStore } from '../src/adapters/persistence/index.js'
import { initialSchema } from '../src/adapters/persistence/schema.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { createAgentServer } from '../src/server.js'

test('manages project membership, personal pins, discussions and source access through the API', async (t) => {
  const workspaceId = randomUUID()
  const owner = { workspaceId, userId: randomUUID() }
  const member = { workspaceId, userId: randomUUID() }
  const outsider = { workspaceId: randomUUID(), userId: randomUUID() }
  const uninvited = { workspaceId, userId: randomUUID() }
  const actors = new Map<string, typeof owner>([owner, member, outsider, uninvited].map((actor) => [actor.userId, actor]))
  const root = await mkdtemp(join(tmpdir(), 'agent-projects-'))
  const store = await openStore({ dataDir: join(root, 'db') })
  const attachments = createAttachmentService({ root: join(root, 'uploads'), libraryRoot: root, libraryWorkspaceId: workspaceId })
  const app = createAgentServer({
    store, provider: new MockProvider(), attachments, webRoot: root,
    identity: (request) => actors.get(String(request.headers['x-test-actor'])) ?? null,
  })
  t.onTestFinished(async () => {
    try { await app.close() } finally { await rm(root, { recursive: true, force: true }) }
  })
  await writeFile(join(root, 'index.html'), 'Agent Server')
  await writeFile(join(root, 'notes.md'), '有访问权限的项目资料')
  await writeFile(join(root, 'other.txt'), '未关联的资料')
  for (const actor of actors.values()) await store.ensureLocalActor(actor)
  const origin = await app.start(0)

  type TestActor = typeof owner
  const read = (path: string, actor: TestActor = owner) => fetch(origin + '/api/v1' + path, {
    headers: { 'x-test-actor': actor.userId },
  })
  const write = (path: string, body: object, actor: TestActor = owner, method = 'POST', key = randomUUID()) =>
    fetch(origin + '/api/v1' + path, {
      method,
      headers: { 'x-test-actor': actor.userId, 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
    })
  async function data<T>(response: Promise<Response>, status = 200): Promise<T> {
    const result = await response
    assert.equal(result.status, status, result.status === status ? undefined : await result.text())
    return (await result.json() as { data: T }).data
  }

  type Project = { id: string; name: string; description: string; pinned: boolean; role: string }
  type FileInfo = { id: string; name: string }
  const input = { name: ' 质量管理 ', description: ' 巡检周报 ', icon: 'briefcase' }
  assert.equal((await write('/projects', { ...input, description: '  ' })).status, 400)
  assert.equal((await write('/projects', { ...input, icon: 'invalid' })).status, 400)
  assert.equal((await fetch(origin + '/api/v1/projects')).status, 401)
  const key = randomUUID()
  const created = await data<Project>(write('/projects', input, owner, 'POST', key), 201)
  assert.deepEqual(await data(write('/projects', input, owner, 'POST', key), 201), created)
  assert.equal((await write('/projects', { ...input, name: '不同请求' }, owner, 'POST', key)).status, 409)
  assert.deepEqual(created, { id: created.id, icon: 'briefcase', name: '质量管理', description: '巡检周报', pinned: false, role: 'owner' })
  const project = '/projects/' + created.id
  assert.equal((await fetch(origin + project + '?tab=files')).status, 200)
  assert.equal((await fetch(origin + '/projects/pinned')).status, 200)
  assert.deepEqual(await data<Project[]>(read('/projects')), [created])
  assert.deepEqual(await data(read('/projects', member)), [])
  assert.equal((await read(project, outsider)).status, 403)
  assert.equal((await read(project, uninvited)).status, 403)

  assert.equal((await data<Project>(write(project + '/pin', { pinned: true }, owner, 'PATCH'))).pinned, true)
  assert.equal((await data<Project[]>(read('/projects')))[0]?.pinned, true)
  assert.deepEqual(await data(read(project + '/members')), {
    members: [{ userId: owner.userId, role: 'owner', isCurrentUser: true }],
    candidates: [member, uninvited].sort((a, b) => a.userId.localeCompare(b.userId)).map(({ userId }) => ({ userId })),
  })
  assert.equal((await write(project + '/members', { userId: outsider.userId })).status, 404)
  await data(write(project + '/members', { userId: member.userId }))
  await data(write(project + '/members', { userId: member.userId }))
  assert.equal((await write(project + '/members', { userId: uninvited.userId }, member)).status, 403)
  assert.deepEqual(await data(read(project + '/members', member)), {
    members: [
      { userId: owner.userId, role: 'owner', isCurrentUser: false },
      { userId: member.userId, role: 'member', isCurrentUser: true },
    ],
    candidates: [],
  })
  assert.equal((await data<Project>(read(project, member))).pinned, false)
  await data(write(project + '/pin', { pinned: false }, owner, 'PATCH'))

  const { projects: homeProjects } = await data<{ projects: Project[] }>(read('/home'))
  assert.equal(homeProjects[0]?.id, created.id)
  const { projects: selectable } = await data<{ projects: Project[] }>(read('/home/options'))
  assert.equal(selectable[0]?.id, created.id)
  const { conversationId } = await data<{ conversationId: string }>(write('/conversations', {
    providerId: 'codex', projectId: created.id, text: '本周巡检有哪些问题？',
  }), 201)
  type Detail = { latestDiscussion: { id: string; title: string; question: string } | null }
  assert.deepEqual((await data<Detail>(read(project))).latestDiscussion, {
    id: conversationId, title: '本周巡检有哪些问题？', question: '本周巡检有哪些问题？',
  })
  assert.equal((await data<Detail>(read(project, member))).latestDiscussion, null)
  assert.deepEqual((await data<{ items: unknown[] }>(read('/conversations?view=project&projectId=' + created.id, member))).items, [])
  await data(write('/conversations/' + conversationId + '/view-state', { archived: true }, owner, 'PATCH'))
  assert.equal((await data<Detail>(read(project))).latestDiscussion, null)

  const { items: files } = await data<{ items: FileInfo[] }>(read('/library/files'))
  const file = files.find(({ name }) => name === 'notes.md')!
  const notLinked = files.find(({ name }) => name === 'other.txt')!
  assert.equal((await read(project + '/files/' + notLinked.id)).status, 404)
  assert.equal((await write(project + '/files', { fileId: file.id }, uninvited)).status, 403)
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await data(write(project + '/files', { fileId: file.id })), file)
  }
  const { items: linked } = await data<{ items: FileInfo[] }>(read(project + '/files', member))
  assert.equal(linked.length, 1)
  assert.equal(linked[0]?.name, file.name)
  assert.notEqual(linked[0]?.id, file.id)
  assert.equal((await read(project + '/files/' + linked[0]!.id, uninvited)).status, 403)
  assert.equal((await read(project + '/files/' + file.id, member)).status, 404)
  assert.deepEqual(await data(read(project + '/files/' + linked[0]!.id, member)), {
    ...linked[0], text: '有访问权限的项目资料',
  })
  await rm(join(root, 'notes.md'))
  assert.deepEqual(await data(read(project + '/files', member)), { items: [], available: true })
  assert.equal((await read(project + '/files/' + linked[0]!.id, member)).status, 404)
  await writeFile(join(root, 'notes.md'), '更新后的资料')
  const { items: [replacement] } = await data<{ items: FileInfo[] }>(read('/library/files?q=notes'))
  assert.ok(replacement && replacement.id !== file.id)
  assert.equal((await read(project + '/files/' + replacement.id)).status, 404)
  assert.deepEqual(await data(read(project + '/files')), { items: [], available: true })
  await data(write(project + '/files', { fileId: replacement.id }))
  assert.deepEqual(await data(read(project + '/files/' + replacement.id)), { ...replacement, text: '更新后的资料' })
  assert.deepEqual(await data(read(project + '/files')), { items: [replacement], available: true })
})

test('upgrades a version 1 workspace while retaining its seeded project and conversations', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-projects-v1-'))
  t.onTestFinished(() => rm(dataDir, { recursive: true, force: true }))
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  const project = { id: randomUUID(), name: '已有项目' }
  const conversationId = randomUUID()
  const original = new PGlite(dataDir)
  try {
    await original.exec('CREATE TABLE schema_migrations (version integer PRIMARY KEY); INSERT INTO schema_migrations VALUES (1);')
    await original.exec(initialSchema)
    await original.query('INSERT INTO workspaces VALUES ($1)', [actor.workspaceId])
    await original.query('INSERT INTO users VALUES ($1)', [actor.userId])
    await original.query('INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ($1, $2)', [actor.workspaceId, actor.userId])
    await original.query('INSERT INTO projects (workspace_id, id, name) VALUES ($1, $2, $3)', [actor.workspaceId, project.id, project.name])
    await original.query('INSERT INTO project_memberships (workspace_id, project_id, user_id) VALUES ($1, $2, $3)', [
      actor.workspaceId, project.id, actor.userId,
    ])
    await original.query(`
      INSERT INTO conversations (id, workspace_id, owner_id, project_id, title, provider_id, last_message_seq)
      VALUES ($1, $2, $3, $4, '已有会话', 'codex', 1)
    `, [conversationId, actor.workspaceId, actor.userId, project.id])
    await original.query(`
      INSERT INTO messages (id, workspace_id, conversation_id, message_seq, role, body)
      VALUES ($1, $2, $3, 1, 'user', '保留旧问题')
    `, [randomUUID(), actor.workspaceId, conversationId])
  } finally {
    await original.close()
  }
  const upgraded = await openStore({ dataDir })
  try {
    await upgraded.ensureLocalActor(actor, [project])
    assert.deepEqual(await upgraded.projects(actor), [project])
    const detail = await upgraded.projectManagement.detail(actor, project.id)
    assert.equal(detail.role, 'owner')
    assert.equal(detail.latestDiscussion?.question, '保留旧问题')
    assert.equal(detail.latestDiscussion?.id, conversationId)
    await upgraded.projectManagement.pin(actor, project.id, true)
  } finally {
    await upgraded.close()
  }
  const restarted = await openStore({ dataDir })
  try {
    assert.equal((await restarted.projectManagement.detail(actor, project.id)).pinned, true)
  } finally {
    await restarted.close()
  }
})
