import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { test, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { authorizedItem, authorizedVersion, placeLibraryItem, readCatalogPage, recordLibraryUse } from '../src/adapters/persistence/library-catalog.js'
import { saveLibraryItem, writeLibraryItem } from '../src/adapters/persistence/library-items.js'
import { createLibrarySpaces } from '../src/adapters/persistence/library-spaces.js'

async function fixture(t: TestContext) {
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL ?? (isBuiltin('node:sqlite') ? 'sqlite::memory:' : undefined) })
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  const owner = { workspaceId: randomUUID(), userId: randomUUID() }
  const member = { ...owner, userId: randomUUID() }
  await store.ensureLocalActor(owner)
  await store.ensureLocalActor(member)
  return { database, store, owner, member }
}

test('creates expert directories concurrently and preserves public IDs across revisions', async (t) => {
  const { store, owner, member } = await fixture(t)
  const experts = store.expertManagement
  const folders = await Promise.all(['测试', '一', '二'].map(name => experts.createFolder(owner, { name })))
  const folder = folders[0]!
  await Promise.all(['三', '四'].map(name => experts.createFolder(owner, { name })))
  assert.equal((await experts.listFolders(owner)).length, 7)
  await assert.rejects(experts.renameFolder(owner, folder.id, { name: '研发协作' }), { code: 'EXPERT_FOLDER_NAME_TAKEN' })
  const input = { name: '专家', code: 'tester', instruction: '版本一', folderId: folder.id, skillIds: ['audit'] }
  const expert = await experts.create(owner, input, randomUUID())
  await assert.rejects(experts.create(owner, input), { code: 'EXPERT_CODE_TAKEN' })
  assert.equal((await experts.update(owner, expert.id, { instruction: '版本二' })).version, 2)
  await experts.setShare(owner, expert.id, { userId: member.userId, shared: true })
  assert.deepEqual((await experts.resolve(member, expert.id))?.skillIds, ['audit'])
  await experts.pin(member, expert.id, true)
  await experts.renameFolder(owner, folder.id, { name: '新目录' })
  assert.equal((await experts.detail(owner, expert.id)).category, '新目录')
  assert.equal((await experts.list(member)).find(({ id }) => id === expert.id)?.pinned, true)
  await experts.removeFolder(owner, folder.id)
  assert.equal((await experts.detail(owner, expert.id)).folderId, null)
  await experts.remove(owner, expert.id)
})

test('links catalog IDs to private projects and shared spaces across concurrent updates', async (t) => {
  const { database, store, owner, member } = await fixture(t)
  const projects = store.projectManagement
  const projectInput = { name: '项目', description: '', icon: 'folder' as const }
  const project = await projects.create(owner, randomUUID(), projectInput)
  await assert.rejects(projects.create(owner, randomUUID(), projectInput), { code: 'PROJECT_NAME_TAKEN' })
  assert.equal((await projects.pin(owner, project.id, true)).pinned, true)
  assert.deepEqual(await projects.list(member), [])
  await assert.rejects(projects.pin(member, project.id, true), { code: 'FORBIDDEN' })
  await assert.rejects(projects.detail(member, project.id), { code: 'FORBIDDEN' })

  const conversationId = await database.transaction(async tx => {
    await tx.run(`INSERT INTO conversations (workspace_id, owner_id, project_id, title, provider_id)
      VALUES ($1, $2, $3, '项目讨论', 'codex')`, [owner.workspaceId, owner.userId, project.id])
    const [conversation] = await tx.rows('SELECT id FROM conversations WHERE workspace_id = $1 AND project_id = $2',
      [owner.workspaceId, project.id])
    assert.ok(conversation)
    await tx.run(`INSERT INTO messages (message_id, workspace_id, conversation_id, message_seq, role, body)
      VALUES ($1, $2, $3, 1, 'user', '项目进展如何？')`, [randomUUID(), owner.workspaceId, conversation.id])
    return String(conversation.id)
  })
  assert.deepEqual((await projects.detail(owner, project.id)).latestDiscussion, {
    id: conversationId, title: '项目讨论', question: '项目进展如何？',
  })

  const source = { name: '资料.md', version: '1' }
  await projects.linkSource(owner, project.id, source)
  await projects.linkSource(owner, project.id, { ...source, version: '2' })
  await assert.rejects(projects.sources(member, project.id), { code: 'FORBIDDEN' })
  await assert.rejects(projects.linkSource(member, project.id, source), { code: 'FORBIDDEN' })
  assert.deepEqual(await projects.sources(owner, project.id), [{ ...source, version: '2' }])

  const library = createLibrarySpaces(database)
  const sourceId = (await library.sources(owner))[0]!.id
  assert.deepEqual(await library.members(owner, sourceId), [{ id: member.userId, displayName: member.userId }])
  const space = await library.createSpace(owner, randomUUID(), { sourceId, name: '项目文档', memberIds: [member.userId] })
  await library.renameSpace(owner, space.id, 'Straße')
  await assert.rejects(library.createSpace(owner, randomUUID(), { sourceId, name: 'STRASSE' }), { code: 'LIBRARY_SPACE_NAME_CONFLICT' })
  await library.updateOverview(owner, space.id, { markdown: '介绍', revision: space.overview.revision })
  assert.equal((await library.sources(member))[0]!.spaces[0]?.id, space.id)
  const version = { revision: '1', canRead: true }
  const itemId = await database.transaction(async tx => {
    const resource = { sourceId, remoteKey: '目录/file', name: 'File', type: 'text' as const, version }
    const itemId = await writeLibraryItem(tx, owner, resource)
    assert.match(itemId, /^[1-9]\d*$/)
    assert.equal(await writeLibraryItem(tx, owner, { ...resource, name: 'New File' }), itemId)
    await saveLibraryItem(tx, owner, itemId)
    await placeLibraryItem(tx, owner, sourceId, space.id, itemId)
    await recordLibraryUse(tx, member, itemId, space.id)
    const item = await authorizedItem(tx, member, itemId, space.id)
    assert.ok(item.version_id)
    const { row } = await authorizedVersion(tx, member, item.version_id, space.id)
    assert.equal(row.id, itemId)
    assert.deepEqual(row.space_ids, [space.id])
    assert.equal(row.remote_key, resource.remoteKey)
    assert.equal(row.name, 'New File')
    const query = { q: 'file', view: 'recent' as const, spaceId: space.id }
    const [first] = await readCatalogPage(tx, member, query, undefined, 5)
    assert.equal(first?.id, itemId)
    const cursor = { id: itemId, time: first.sort_at.toISOString() }
    assert.deepEqual(await readCatalogPage(tx, member, query, cursor, 5), [])
    return itemId
  })
  const linked = await Promise.all([1, 2, 3].map(() => database.transaction(tx =>
    writeLibraryItem(tx, owner, { sourceId, remoteKey: '目录/file', name: 'File', type: 'text', version }),
  )))
  assert.deepEqual(linked, [itemId, itemId, itemId])
  await projects.linkCatalogItem(owner, project.id, itemId)
  assert.deepEqual(await projects.catalogItemIds(owner, project.id), [itemId])
  await assert.rejects(projects.catalogItemIds(member, project.id), { code: 'FORBIDDEN' })
  await assert.rejects(projects.linkCatalogItem(member, project.id, itemId), { code: 'FORBIDDEN' })
  await library.removeMember(owner, space.id, member.userId)
  await assert.rejects(library.space(member, space.id), { code: 'NOT_FOUND' })
  await library.archiveSpace(owner, space.id)
  await projects.remove(owner, project.id)
  assert.deepEqual(await projects.list(owner), [])
})
