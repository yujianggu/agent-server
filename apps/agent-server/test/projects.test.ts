import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { test } from 'vitest'
import { createAttachmentService } from '../src/adapters/attachments/text-files.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { openStore, Store } from '../src/adapters/persistence/index.js'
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
  const invalidName = await write('/projects', { ...input, name: '研发/测试' })
  assert.equal(invalidName.status, 400)
  assert.equal((await invalidName.json() as { error: { code: string } }).error.code, 'INVALID_PROJECT_NAME')
  assert.equal((await write('/projects', { ...input, description: '  ' })).status, 400)
  assert.equal((await write('/projects', { ...input, icon: 'invalid' })).status, 400)
  assert.equal((await fetch(origin + '/api/v1/projects')).status, 401)
  const key = randomUUID()
  const created = await data<Project>(write('/projects', input, owner, 'POST', key), 201)
  assert.deepEqual(await data(write('/projects', input, owner, 'POST', key), 201), created)
  const duplicate = await write('/projects', input)
  assert.equal(duplicate.status, 409)
  const duplicateBody = await duplicate.json() as { error: { code: string } }
  assert.equal(duplicateBody.error.code, 'PROJECT_NAME_TAKEN')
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
  assert.equal((await write(project, {}, member, 'DELETE')).status, 403)
  assert.equal(await data(write(project, {}, owner, 'DELETE')), created.id)
  assert.equal(await data(write(project, {}, owner, 'DELETE')), created.id)
  assert.equal((await read(project + '/files', member)).status, 403)
  assert.deepEqual((await data<{ items: FileInfo[] }>(read('/library/files?q=notes'))).items, [replacement])
  const { conversation } = await data<{ conversation: { archived: boolean; projectId: string | null } }>(read('/conversations/' + conversationId))
  assert.equal(conversation.projectId, null)
  assert.equal(conversation.archived, true)
  assert.equal((await write('/projects', input, owner, 'POST', key)).status, 403)
  assert.deepEqual(await data(read('/projects')), [])
})

test('reserves directory names per creator across workspaces, including seeds and concurrent requests', async (t) => {
  const store = await openStore()
  t.onTestFinished(() => store.close())
  const owner = { workspaceId: randomUUID(), userId: randomUUID() }
  const otherWorkspace = { ...owner, workspaceId: randomUUID() }
  const member = { ...owner, userId: randomUUID() }
  const seed = { id: randomUUID(), name: 'Seed' }
  await store.ensureLocalActor(owner, [seed])
  await store.ensureLocalActor(member, [seed])
  await store.ensureLocalActor(otherWorkspace)
  const create = (actor: typeof owner, name: string, key = randomUUID()) =>
    store.projectManagement.create(actor, key, { name, icon: 'folder', description: '测试' })
  const conflict = { code: 'PROJECT_NAME_TAKEN', status: 409 }

  await assert.rejects(create(otherWorkspace, 'seed'), conflict)
  const ownProject = await create(member, 'Seed')
  assert.equal(ownProject.role, 'owner')
  for (const [name, equivalent] of [['ΟΣ', 'οσ'], ['Straße', 'STRASSE']] as const) {
    await create(owner, name)
    await assert.rejects(create(otherWorkspace, equivalent), conflict)
  }
  const requests = [
    { actor: owner, name: 'Résumé', key: randomUUID() },
    { actor: otherWorkspace, name: 'RE\u0301SUME\u0301', key: randomUUID() },
  ]
  const results = await Promise.allSettled(requests.map(({ actor, name, key }) => create(actor, name, key)))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  for (const [index, result] of results.entries()) {
    const { actor, name, key } = requests[index]!
    if (result.status === 'rejected') {
      assert.equal(result.reason.code, conflict.code)
      await assert.rejects(create(actor, name, key), conflict)
    } else {
      assert.deepEqual(await create(actor, name, key), result.value)
    }
  }
  // A seed with a different ID cannot claim a name that already belongs to a project.
  await store.ensureLocalActor(otherWorkspace, [{ ...seed, id: randomUUID(), name: 'SEED' }])
  assert.ok(!(await store.projects(otherWorkspace)).some(project => project.name === 'SEED'))
})

test('upgrades version 10 name reservations and replays only the matching pre-NFC create request', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-project-names-v10-'))
  t.onTestFinished(() => rm(dataDir, { recursive: true, force: true }))
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  const bootstrap = await openStore({ dataDir })
  await bootstrap.ensureLocalActor(actor)
  await bootstrap.close()
  const original = new PGlite(dataDir)
  const key = randomUUID()
  const projectId = randomUUID()
  const legacyName = 'Cafe\u0301 Straße'
  const normalizedName = legacyName.normalize('NFC')
  const description = '原始描述'
  try {
    await original.query('DELETE FROM schema_migrations WHERE version = 11')
    await original.query(`
      INSERT INTO projects (workspace_id, id, name, icon, description, directory_owner_id, directory_name_key)
      VALUES ($1, $2, $3, 'folder', $4, $5, $6)
    `, [actor.workspaceId, projectId, legacyName, description, actor.userId, normalizedName.toLowerCase()])
    await original.query(`
      INSERT INTO project_memberships (workspace_id, project_id, user_id, role) VALUES ($1, $2, $3, 'owner')
    `, [actor.workspaceId, projectId, actor.userId])
    const oldHash = createHash('sha256').update(JSON.stringify({ description, icon: 'folder', name: legacyName })).digest('hex')
    await original.query(`
      INSERT INTO idempotency_requests (workspace_id, user_id, scope_id, operation, key, payload_hash, result)
      VALUES ($1, $2, $1, 'create-project', $3, $4, $5)
    `, [actor.workspaceId, actor.userId, key, oldHash, JSON.stringify({ projectId })])
  } finally {
    await original.close()
  }
  const upgraded = await openStore({ dataDir })
  try {
    const input = { description, icon: 'folder' as const, name: normalizedName }
    const replay = await upgraded.projectManagement.create(actor, key, input)
    assert.equal(replay.id, projectId)
    assert.equal(replay.name, legacyName)
    for (const changed of [{ description: '其他描述' }, { icon: 'rocket' as const }, { name: '其他项目' }]) {
      await assert.rejects(upgraded.projectManagement.create(actor, key, { ...input, ...changed }), {
        code: 'IDEMPOTENCY_CONFLICT',
      })
    }
    await assert.rejects(upgraded.projectManagement.create(actor, randomUUID(), { ...input, name: 'CAFÉ STRASSE' }), {
      code: 'PROJECT_NAME_TAKEN',
    })
  } finally {
    await upgraded.close()
  }
})

test('upgrades a version 1 workspace while retaining its seeded project and conversations', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-projects-v1-'))
  t.onTestFinished(() => rm(dataDir, { recursive: true, force: true }))
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  const project = { id: randomUUID(), name: '已有项目', icon: 'users' }
  const legacyDuplicate = { id: randomUUID(), name: project.name }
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
    await original.query('INSERT INTO projects (workspace_id, id, name) VALUES ($1, $2, $3)', [actor.workspaceId, legacyDuplicate.id, legacyDuplicate.name])
    await original.query('INSERT INTO project_memberships (workspace_id, project_id, user_id) VALUES ($1, $2, $3)', [
      actor.workspaceId, legacyDuplicate.id, actor.userId,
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
    assert.deepEqual(await upgraded.projects(actor), [project, legacyDuplicate].sort((a, b) => a.id.localeCompare(b.id)))
    await assert.rejects(upgraded.projectManagement.create(actor, randomUUID(), {
      name: project.name, icon: 'folder', description: '重名',
    }), { code: 'PROJECT_NAME_TAKEN' })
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
    await restarted.ensureLocalActor(actor, [{ ...project, icon: 'code' }])
    assert.deepEqual(await restarted.projects(actor), [project, legacyDuplicate].sort((a, b) => a.id.localeCompare(b.id)))
    assert.equal((await restarted.projectManagement.detail(actor, project.id)).pinned, true)
    const [first, last] = [project, legacyDuplicate].sort((a, b) => a.id.localeCompare(b.id))
    const input = { name: project.name, icon: 'folder' as const, description: '新项目' }
    await restarted.projectManagement.remove(actor, first!.id)
    await assert.rejects(restarted.projectManagement.create(actor, randomUUID(), input), { code: 'PROJECT_NAME_TAKEN' })
    await restarted.projectManagement.remove(actor, last!.id)
    assert.equal((await restarted.projectManagement.create(actor, randomUUID(), input)).name, input.name)
  } finally {
    await restarted.close()
  }
})

test('only an owner can remove a project, preserving authorized personal chats and releasing its name', async (t) => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  const projects = store.projectManagement
  const owner = { workspaceId: randomUUID(), userId: randomUUID() }
  const member = { ...owner, userId: randomUUID() }
  const revoked = { ...owner, userId: randomUUID() }
  const stranger = { ...owner, userId: randomUUID() }
  const seed = { id: randomUUID(), name: '旅行' }
  await store.ensureLocalActor(owner, [seed])
  for (const actor of [member, revoked, stranger]) await store.ensureLocalActor(actor)
  for (const actor of [member, revoked]) await projects.addMember(owner, seed.id, actor.userId)
  const send = (actor: typeof owner, text: string) =>
    store.submit(actor, randomUUID(), { text, providerId: 'codex', projectId: seed.id })
  const ownerChat = await send(owner, '我的会话')
  const memberChat = await send(member, '成员会话')
  const revokedChat = await send(revoked, '已失去权限')
  await database.transaction(tx => tx.rows(`
    UPDATE project_memberships SET active = false WHERE workspace_id = $1 AND project_id = $2 AND user_id = $3
  `, [owner.workspaceId, seed.id, revoked.userId]))
  const forbidden = { code: 'FORBIDDEN' }
  await assert.rejects(projects.remove(member, seed.id), forbidden)
  await assert.rejects(projects.remove(stranger, seed.id), forbidden)
  await projects.pin(member, seed.id, true)
  await Promise.all([projects.remove(owner, seed.id), projects.remove(owner, seed.id)])
  await store.ensureLocalActor(owner, [seed])
  await store.ensureLocalActor(stranger, [seed])
  for (const actor of [owner, member, revoked, stranger]) {
    assert.deepEqual(await projects.list(actor), [])
    assert.deepEqual(await store.projects(actor), [])
    await assert.rejects(projects.detail(actor, seed.id), forbidden)
  }
  await assert.rejects(send(member, '新项目会话'), forbidden)
  await assert.rejects(projects.addMember(owner, seed.id, stranger.userId), forbidden)
  await assert.rejects(projects.remove(stranger, seed.id), forbidden)
  for (const [actor, chat] of [[owner, ownerChat], [member, memberChat]] as const) {
    const detail = await store.detail(actor, chat.conversationId, 10)
    assert.equal(detail.conversation.projectId, null)
    assert.equal(detail.messages.length, 1)
  }
  await assert.rejects(store.detail(member, ownerChat.conversationId, 10), { code: 'NOT_FOUND' })
  await assert.rejects(store.detail(revoked, revokedChat.conversationId, 10), { code: 'NOT_FOUND' })
  const replacement = await projects.create(owner, randomUUID(), { name: seed.name, description: '重建', icon: 'folder' })
  await projects.remove(owner, seed.id)
  assert.notEqual(replacement.id, seed.id)
  assert.equal((await projects.detail(owner, replacement.id)).id, replacement.id)
})
