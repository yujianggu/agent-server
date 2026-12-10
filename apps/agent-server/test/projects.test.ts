import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { test } from 'vitest'
import { createAttachmentService } from '../src/adapters/attachments/text-files.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { openStore, Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { createAgentServer } from '../src/server.js'

test('keeps projects, pins, discussions and linked files private through the API', async (t) => {
  const workspaceId = randomUUID()
  const owner = { workspaceId, userId: randomUUID() }
  const member = { workspaceId, userId: randomUUID() }
  const outsider = { workspaceId: randomUUID(), userId: randomUUID() }
  const uninvited = { workspaceId, userId: randomUUID() }
  const actors = new Map<string, typeof owner>([owner, member, outsider, uninvited].map((actor) => [actor.userId, actor]))
  const root = await mkdtemp(join(tmpdir(), 'agent-projects-'))
  const database = await openDatabase({ dataDir: join(root, 'db') })
  const store = new Store(database)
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
  assert.match(created.id, /^[1-9]\d*$/)
  const [record] = await database.transaction(tx => tx.rows<{ id: string }>(
    'SELECT CAST(id AS TEXT) AS id FROM projects WHERE workspace_id = $1 AND name = $2',
    [workspaceId, created.name],
  ))
  assert.equal(created.id, record?.id)
  assert.deepEqual(await data(write('/projects', input, owner, 'POST', key), 201), created)
  const duplicate = await write('/projects', input)
  assert.equal(duplicate.status, 409)
  const duplicateBody = await duplicate.json() as { error: { code: string } }
  assert.equal(duplicateBody.error.code, 'PROJECT_NAME_TAKEN')
  assert.equal((await write('/projects', { ...input, name: '不同请求' }, owner, 'POST', key)).status, 409)
  assert.deepEqual(created, { id: created.id, icon: 'briefcase', name: '质量管理', description: '巡检周报', pinned: false, role: 'owner' })
  const project = '/projects/' + created.id
  for (const invalidId of [randomUUID(), '0', '01', '9223372036854775808']) {
    assert.equal((await read('/projects/' + invalidId)).status, 400)
  }
  assert.equal((await fetch(origin + project + '?tab=files')).status, 200)
  assert.equal((await fetch(origin + '/projects/pinned')).status, 200)
  assert.deepEqual(await data<Project[]>(read('/projects')), [created])
  assert.equal((await read(project, outsider)).status, 403)
  assert.equal((await read(project, uninvited)).status, 403)

  assert.deepEqual(await data(read('/projects', member)), [])
  assert.equal((await read(project, member)).status, 403)
  assert.equal((await write(project + '/pin', { pinned: true }, member, 'PATCH')).status, 403)
  assert.equal((await data<Project>(write(project + '/pin', { pinned: true }, owner, 'PATCH'))).pinned, true)
  assert.equal((await data<Project[]>(read('/projects')))[0]?.pinned, true)
  assert.equal((await read(project + '/members')).status, 404)
  assert.equal((await write(project + '/members', { userId: uninvited.userId })).status, 404)
  await data(write(project + '/pin', { pinned: false }, owner, 'PATCH'))

  const { projects: homeProjects } = await data<{ projects: Project[] }>(read('/home'))
  assert.equal(homeProjects[0]?.id, created.id)
  const { projects: selectable } = await data<{ projects: Project[] }>(read('/home/options'))
  assert.equal(selectable[0]?.id, created.id)
  for (const endpoint of ['/home', '/home/options']) {
    assert.deepEqual((await data<{ projects: Project[] }>(read(endpoint, member))).projects, [])
  }
  assert.equal((await read('/home/options?projectId=' + created.id, member)).status, 403)
  assert.equal((await write('/conversations', { providerId: 'codex', projectId: created.id, text: '成员不能发送' }, member)).status, 403)
  const { conversationId } = await data<{ conversationId: string }>(write('/conversations', {
    providerId: 'codex', projectId: created.id, text: '本周巡检有哪些问题？',
  }), 201)
  type Detail = { latestDiscussion: { id: string; title: string; question: string } | null }
  assert.deepEqual((await data<Detail>(read(project))).latestDiscussion, {
    id: conversationId, title: '本周巡检有哪些问题？', question: '本周巡检有哪些问题？',
  })
  assert.equal((await read('/conversations/' + conversationId, member)).status, 404)
  assert.equal((await read('/conversations?view=project&projectId=' + created.id, member)).status, 403)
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
  const { items: linked } = await data<{ items: FileInfo[] }>(read(project + '/files'))
  assert.deepEqual(linked, [file])
  assert.equal((await read(project + '/files', member)).status, 403)
  assert.equal((await read(project + '/files/' + file.id, member)).status, 403)
  assert.deepEqual(await data(read(project + '/files/' + file.id)), {
    ...file, text: '有访问权限的项目资料',
  })
  await rm(join(root, 'notes.md'))
  assert.deepEqual(await data(read(project + '/files')), { items: [], available: true })
  assert.equal((await read(project + '/files/' + file.id)).status, 404)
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
  const { conversation } = await data<{ conversation: { archived: boolean; projectId: string } }>(read('/conversations/' + conversationId))
  assert.equal(conversation.projectId, (await store.personalProject(owner)).id)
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
  const seed = { id: '10001', name: 'Seed' }
  await store.ensureLocalActor(owner, [seed])
  await store.ensureLocalActor(member, [{ ...seed, icon: 'folder' }])
  assert.deepEqual(await store.projects(member), [])
  assert.deepEqual(await store.projects(owner), [seed])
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
  await store.ensureLocalActor(otherWorkspace, [{ ...seed, id: '10002', name: 'SEED' }])
  assert.ok(!(await store.projects(otherWorkspace)).some(project => project.name === 'SEED'))
})

test('keeps generated local seeds removed after the server config is reapplied', async t => {
  const store = await openStore()
  t.onTestFinished(() => store.close())
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  const seed = { name: '启动项目' }
  await store.ensureLocalActor(actor, [seed])
  const [project] = await store.projects(actor)
  assert.ok(project)
  assert.match(project.id, /^[1-9]\d*$/)
  await store.projectManagement.remove(actor, project.id)
  await store.ensureLocalActor(actor, [seed])
  assert.deepEqual(await store.projects(actor), [])
})

test('rejects legacy project data without renaming its primary key or rewriting rows', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-legacy-projects-'))
  t.onTestFinished(() => rm(dataDir, { recursive: true, force: true }))
  const original = new PGlite(dataDir)
  try {
    await original.exec(`
      CREATE TABLE schema_migrations (version integer PRIMARY KEY);
      INSERT INTO schema_migrations VALUES (20);
      CREATE TABLE projects (workspace_id text, id text, name text, PRIMARY KEY (workspace_id, id));
      INSERT INTO projects VALUES ('w', 'p', '已有项目');
    `)
  } finally {
    await original.close()
  }
  await assert.rejects(openStore({ dataDir }), /Incompatible database schema/)
  const reopened = new PGlite(dataDir)
  try {
    assert.deepEqual((await reopened.query('SELECT * FROM projects')).rows, [{ workspace_id: 'w', id: 'p', name: '已有项目' }])
    assert.deepEqual((await reopened.query('SELECT * FROM schema_migrations')).rows, [{ version: 20 }])
  } finally {
    await reopened.close()
  }
})

test('only an owner can remove a project, moving their own chats and releasing its name', async (t) => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  const projects = store.projectManagement
  const owner = { workspaceId: randomUUID(), userId: randomUUID() }
  const member = { ...owner, userId: randomUUID() }
  const stranger = { ...owner, userId: randomUUID() }
  const seed = { id: '10001', name: '旅行' }
  await store.ensureLocalActor(owner, [seed])
  for (const actor of [member, stranger]) await store.ensureLocalActor(actor)
  const memberChatId = await database.transaction(async tx => {
    const [conversation] = await tx.rows(`
      INSERT INTO conversations (workspace_id, project_id, owner_id, title, provider_id)
      VALUES ($1, $2, $3, '旧成员的会话', 'codex') RETURNING id
    `, [owner.workspaceId, seed.id, member.userId])
    assert.ok(conversation)
    return String(conversation.id)
  })
  const send = (actor: typeof owner, text: string) =>
    store.submit(actor, randomUUID(), { text, providerId: 'codex', projectId: seed.id })
  const ownerChat = await send(owner, '我的会话')
  const forbidden = { code: 'FORBIDDEN' }
  await assert.rejects(store.detail(member, memberChatId, 10), { code: 'NOT_FOUND' })
  await assert.rejects(projects.remove(member, seed.id), forbidden)
  await assert.rejects(projects.remove(stranger, seed.id), forbidden)
  await Promise.all([projects.remove(owner, seed.id), projects.remove(owner, seed.id)])
  await store.ensureLocalActor(owner, [seed])
  await store.ensureLocalActor(stranger, [seed])
  for (const actor of [owner, member, stranger]) {
    assert.deepEqual(await projects.list(actor), [])
    assert.deepEqual(await store.projects(actor), [])
    await assert.rejects(projects.detail(actor, seed.id), forbidden)
  }
  await assert.rejects(send(member, '新项目会话'), forbidden)
  await assert.rejects(projects.remove(stranger, seed.id), forbidden)
  const detail = await store.detail(owner, ownerChat.conversationId, 10)
  assert.equal(detail.conversation.projectId, (await store.personalProject(owner)).id)
  assert.equal(detail.messages.length, 1)
  await assert.rejects(store.detail(member, ownerChat.conversationId, 10), { code: 'NOT_FOUND' })
  for (const actor of [owner, member]) await assert.rejects(store.detail(actor, memberChatId, 10), { code: 'NOT_FOUND' })
  const replacement = await projects.create(owner, randomUUID(), { name: seed.name, description: '重建', icon: 'folder' })
  await projects.remove(owner, seed.id)
  assert.notEqual(replacement.id, seed.id)
  assert.equal((await projects.detail(owner, replacement.id)).id, replacement.id)
})
