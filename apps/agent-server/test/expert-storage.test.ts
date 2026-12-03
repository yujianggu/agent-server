import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { resolveExpert } from '../src/adapters/persistence/experts.js'
import { openStore, Store, StoreError } from '../src/adapters/persistence/index.js'

const owner = { workspaceId: 'experts', userId: 'owner' }
const member = { workspaceId: owner.workspaceId, userId: 'member' }
const outsider = { workspaceId: 'other-workspace', userId: owner.userId }
const presetId = 'a433c800-75c6-4dcd-921d-5315e562cb33'
const input = {
  name: '质量工单专家', code: 'quality-tickets', category: '质量安全',
  instruction: '核对异常信息，生成工单草稿。', skillIds: ['quality-triage'], pluginIds: ['tickets@team'],
}

function matchesCode(code: string) {
  return (error: unknown) => error instanceof StoreError && error.code === code
}

test('manages workspace experts while preserving permissions and builtin IDs', async (t) => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(owner)
  await store.ensureLocalActor(member)
  await store.ensureLocalActor(outsider)
  const experts = store.expertManagement

  const preset = await experts.detail(member, presetId)
  assert.equal(preset.name, '架构设计')
  assert.equal(preset.builtin, true)
  assert.equal(preset.canManage, false)
  await assert.rejects(experts.update(owner, presetId, { enabled: false }), matchesCode('FORBIDDEN'))
  await assert.rejects(experts.create(owner, { ...input, code: preset.code }), matchesCode('EXPERT_CODE_TAKEN'))

  const revoked = async () => { throw new StoreError('EXPERT_CAPABILITY_UNAVAILABLE', 422) }
  await assert.rejects(experts.create(owner, input, 'create', revoked), matchesCode('EXPERT_CAPABILITY_UNAVAILABLE'))
  const created = await experts.create(owner, input, 'create')
  assert.deepEqual(await experts.create(owner, input, 'create', revoked), created)
  await assert.rejects(experts.create(owner, { ...input, name: '另一位专家' }, 'create'), matchesCode('IDEMPOTENCY_CONFLICT'))
  assert.equal(created.version, 1)
  assert.equal(created.enabled, true)
  assert.equal(created.canManage, true)
  assert.equal(created.description, '')
  assert.equal(created.instruction, input.instruction)
  const shared = (await experts.list(member)).find(({ id }) => id === created.id)
  assert.equal(shared?.canManage, false)
  assert.equal(shared?.instruction, undefined)
  assert.equal((await experts.detail(member, created.id)).instruction, undefined)
  await assert.rejects(experts.update(member, created.id, { description: '未授权' }), matchesCode('FORBIDDEN'))
  await assert.rejects(experts.detail(outsider, created.id), matchesCode('NOT_FOUND'))
  await assert.rejects(experts.update(outsider, created.id, { enabled: false }), matchesCode('NOT_FOUND'))
  assert.equal(await experts.resolve(outsider, created.id), null)
  await assert.rejects(experts.create(member, input), matchesCode('EXPERT_CODE_TAKEN'))
  assert.notEqual((await experts.create(outsider, input)).id, created.id)

  await database.transaction(async (tx) => {
    await tx.rows('UPDATE workspace_memberships SET active = false WHERE workspace_id = $1 AND user_id = $2', [member.workspaceId, member.userId])
  })
  await assert.rejects(experts.list(member), matchesCode('FORBIDDEN'))
  await assert.rejects(experts.resolve(member, presetId), matchesCode('FORBIDDEN'))
})

test('keeps immutable revisions, handles repeated updates, and checks current enabled state', async (t) => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(owner)
  const experts = store.expertManagement
  const created = await experts.create(owner, input)
  const patch = { instruction: '输出异常原因及处理建议。', pluginIds: [], description: '业务描述' }
  const updated = await experts.update(owner, created.id, patch)
  assert.equal(updated.version, 2)
  assert.deepEqual(await experts.update(owner, created.id, patch), updated)
  const latest = await experts.resolve(owner, created.id)
  assert.equal(latest?.version, 2)
  assert.equal(latest?.instruction, patch.instruction)
  assert.deepEqual(latest?.pluginIds, [])
  const previous = await database.transaction((tx) => resolveExpert(tx, owner, created.id, 1))
  assert.equal(previous?.instruction, input.instruction)
  assert.deepEqual(previous?.pluginIds, input.pluginIds)
  assert.equal(await database.transaction((tx) => resolveExpert(tx, owner, created.id, 7)), null)

  const disabled = await experts.update(owner, created.id, { enabled: false })
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.version, 2)
  assert.equal(await database.transaction((tx) => resolveExpert(tx, owner, created.id, 1)), null)
  assert.equal((await experts.update(owner, created.id, { enabled: true })).version, 2)
  assert.equal((await experts.resolve(owner, created.id))?.instruction, patch.instruction)
})

test('keeps concurrent expert updates and their revisions across database reopen', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-experts-'))
  let store: Store | undefined
  t.onTestFinished(async () => {
    await store?.close()
    await rm(root, { recursive: true, force: true })
  })
  const dataDir = join(root, 'db')
  store = await openStore({ dataDir })
  await store.ensureLocalActor(owner)
  const experts = store.expertManagement
  const created = await experts.create(owner, input)
  const updates = await Promise.all([
    experts.update(owner, created.id, { name: '新版工单专家' }),
    experts.update(owner, created.id, { description: '记录异常及处理动作' }),
  ])
  assert.deepEqual(updates.map(({ version }) => version).sort(), [2, 3])
  await store.close()
  store = undefined
  store = await openStore({ dataDir })
  const reopened = await store.expertManagement.detail(owner, created.id)
  assert.equal(reopened.version, 3)
  assert.equal(reopened.name, '新版工单专家')
  assert.equal(reopened.description, '记录异常及处理动作')
  assert.equal((await store.expertManagement.detail(owner, presetId)).id, presetId)
})

test('stores expert pins per workspace and member without creating an expert revision', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-expert-pins-'))
  const dataDir = join(root, 'db')
  let store: Store | undefined
  t.onTestFinished(async () => {
    await store?.close()
    await rm(root, { recursive: true, force: true })
  })
  store = await openStore({ dataDir })
  await store.ensureLocalActor(owner)
  await store.ensureLocalActor(member)
  await store.ensureLocalActor(outsider)

  const experts = store.expertManagement
  const custom = await experts.create(owner, input)
  assert.equal(custom.pinned, false)
  assert.equal((await experts.pin(member, custom.id, true)).version, custom.version)
  assert.equal((await experts.pin(member, custom.id, true)).pinned, true)
  assert.equal((await experts.detail(owner, custom.id)).pinned, false)
  await assert.rejects(experts.pin(outsider, custom.id, true), matchesCode('NOT_FOUND'))

  await experts.pin(owner, presetId, true)
  assert.equal((await experts.detail(outsider, presetId)).pinned, false)
  assert.equal((await experts.detail(member, presetId)).pinned, false)
  await experts.update(owner, custom.id, { category: '归档', enabled: false })
  assert.equal((await experts.detail(member, custom.id)).pinned, true)
  await experts.pin(owner, custom.id, true)
  const edited = await experts.update(owner, custom.id, { description: '修改信息' })
  assert.equal(edited.pinned, true)

  await store.close()
  store = undefined
  store = await openStore({ dataDir })
  assert.deepEqual((await store.expertManagement.list(member)).filter((expert) => expert.pinned).map(({ id }) => id), [custom.id])
  assert.equal((await store.expertManagement.detail(owner, presetId)).pinned, true)
  assert.equal((await store.expertManagement.pin(member, custom.id, false)).pinned, false)
  assert.equal((await store.expertManagement.pin(member, custom.id, false)).pinned, false)
  assert.equal((await store.expertManagement.detail(owner, custom.id)).pinned, true)
})

test('organizes experts in persistent workspace business categories', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-expert-folders-'))
  const dataDir = join(root, 'db')
  let store: Store | undefined
  t.onTestFinished(async () => {
    await store?.close()
    await rm(root, { recursive: true, force: true })
  })
  store = await openStore({ dataDir })
  await store.ensureLocalActor(owner)
  await store.ensureLocalActor(member)
  await store.ensureLocalActor(outsider)
  const experts = store.expertManagement

  const folder = await experts.createFolder(owner, { name: 'Café' })
  const empty = await experts.createFolder(member, { name: '待使用' })
  const external = await experts.createFolder(outsider, { name: 'Café' })
  assert.deepEqual((await experts.listFolders(member)).filter(({ id }) => id === folder.id || id === empty.id),
    [{ ...folder, canManage: false }, empty])
  assert.ok((await experts.listFolders(outsider)).some(({ id }) => id === external.id))
  await assert.rejects(experts.createFolder(member, { name: 'Cafe\u0301' }), matchesCode('EXPERT_FOLDER_NAME_TAKEN'))
  await assert.rejects(experts.renameFolder(member, folder.id, { name: '修改' }), matchesCode('FORBIDDEN'))
  await assert.rejects(experts.renameFolder(outsider, folder.id, { name: '修改' }), matchesCode('NOT_FOUND'))
  await assert.rejects(experts.renameFolder(owner, folder.id, { name: empty.name }), matchesCode('EXPERT_FOLDER_NAME_TAKEN'))
  await assert.rejects(experts.create(owner, { ...input, folderId: external.id }), matchesCode('NOT_FOUND'))

  const created = await experts.create(owner, { ...input, folderId: folder.id })
  assert.equal((await experts.detail(member, created.id)).folderId, folder.id)
  assert.equal((await experts.detail(member, created.id)).category, folder.name)
  assert.equal((await experts.detail(owner, presetId)).category, '研发协作')
  await assert.rejects(experts.update(member, created.id, { folderId: null }), matchesCode('FORBIDDEN'))
  await assert.rejects(experts.update(owner, created.id, { folderId: external.id }), matchesCode('NOT_FOUND'))
  assert.equal((await experts.renameFolder(owner, folder.id, { name: '常用专家' })).name, '常用专家')
  assert.equal((await experts.detail(member, created.id)).category, '常用专家')
  assert.equal((await experts.update(owner, created.id, { folderId: null })).folderId, null)
  const moved = await experts.update(owner, created.id, { folderId: empty.id })
  assert.equal(moved.folderId, empty.id)
  assert.equal(moved.category, empty.name)
  assert.equal(moved.version, created.version)
  await store.close()
  store = undefined
  store = await openStore({ dataDir })
  assert.equal((await store.expertManagement.list(owner)).find(({ id }) => id === moved.id)?.folderId, empty.id)
  assert.ok((await store.expertManagement.listFolders(owner)).some(({ id, name }) => id === folder.id && name === '常用专家'))
})

test('seeds defaults once and deletes categories and experts without dropping history', async (t) => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(owner)
  await store.ensureLocalActor(member)
  await store.ensureLocalActor(outsider)
  const experts = store.expertManagement
  const defaults = await experts.listFolders(owner)
  assert.deepEqual(defaults.map(({ name }) => name).sort(), ['研发协作', '质量安全'].sort())
  const [engineering] = defaults.filter(({ name }) => name === '研发协作')
  assert.ok(engineering)
  assert.equal((await experts.detail(owner, presetId)).folderId, engineering.id)
  const quality = defaults.find(({ name }) => name === '质量安全')
  assert.ok(quality)
  const created = await experts.create(owner, input)
  assert.equal(created.folderId, quality.id)
  assert.equal((await experts.detail(owner, created.id)).category, quality.name)

  const custom = await experts.createFolder(owner, { name: '团队协作' })
  await assert.rejects(experts.removeFolder(member, custom.id), matchesCode('FORBIDDEN'))
  await assert.rejects(experts.removeFolder(outsider, custom.id), matchesCode('NOT_FOUND'))
  await experts.removeFolder(member, engineering.id)
  assert.equal((await experts.detail(owner, presetId)).folderId, null)
  assert.equal((await experts.detail(owner, presetId)).category, '')
  await experts.removeFolder(member, quality.id)
  const unfiled = await experts.detail(owner, created.id)
  assert.equal(unfiled.folderId, null)
  assert.equal(unfiled.category, '')
  assert.equal(unfiled.version, created.version)
  assert.deepEqual((await experts.listFolders(owner)).map(({ id }) => id), [custom.id])

  await experts.pin(member, created.id, true)
  const turn = await store.submit(owner, 'delete-expert', { providerId: 'codex', defaultExpertId: created.id, text: '创建历史聊天' })
  await assert.rejects(experts.remove(member, created.id), matchesCode('FORBIDDEN'))
  await assert.rejects(experts.remove(outsider, created.id), matchesCode('NOT_FOUND'))
  await assert.rejects(experts.remove(owner, presetId), matchesCode('FORBIDDEN'))
  assert.deepEqual(await experts.remove(owner, created.id), { id: created.id })
  assert.deepEqual(await experts.remove(owner, created.id), { id: created.id })
  await assert.rejects(experts.remove(member, created.id), matchesCode('NOT_FOUND'))
  await assert.rejects(experts.detail(owner, created.id), matchesCode('NOT_FOUND'))
  await assert.rejects(experts.pin(member, created.id, true), matchesCode('NOT_FOUND'))
  assert.equal(await experts.resolve(owner, created.id), null)
  assert.equal((await store.detail(owner, turn.conversationId, 10)).turns[0]?.expert?.id, created.id)
  const counts = await database.transaction(tx => tx.rows<{ pins: number; revisions: number }>(
    `SELECT (SELECT count(*)::int FROM expert_pins WHERE expert_id = $1) AS pins,
      (SELECT count(*)::int FROM expert_revisions WHERE expert_id = $1) AS revisions`, [created.id],
  ))
  assert.deepEqual(counts, [{ pins: 0, revisions: 1 }])
  assert.notEqual((await experts.create(owner, { ...input, category: '' })).id, created.id)
})

test('upgrades older experts and preserves explicit folder assignments and category ownership', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-expert-category-migration-'))
  const dataDir = join(root, 'db')
  let store: Store | undefined
  t.onTestFinished(async () => {
    await store?.close()
    await rm(root, { recursive: true, force: true })
  })
  const database = await openDatabase({ dataDir })
  store = new Store(database)
  await store.ensureLocalActor(owner)
  await store.ensureLocalActor(member)
  const existingFolder = randomUUID()
  const legacyWithFolder = randomUUID()
  const legacyUnfiled = randomUUID()
  const equivalentUnfiled = randomUUID()
  await database.transaction(async (tx) => {
    // Reconstruct migration 16 before inserting data through its storage layout.
    await tx.exec(`
      DELETE FROM schema_migrations WHERE version = 17;
      DROP TABLE expert_category_initializations;
      ALTER TABLE expert_folders DROP COLUMN default_kind;
      ALTER TABLE expert_folders ALTER COLUMN owner_id SET NOT NULL;
      DROP INDEX active_expert_code;
      ALTER TABLE experts DROP COLUMN removed_at;
      ALTER TABLE experts ADD UNIQUE (workspace_id, code);
    `)
    await tx.rows(`
      INSERT INTO expert_folders (workspace_id, id, owner_id, name, name_key) VALUES ($1, $2, $3, '研发协作', '研发协作')
    `, [owner.workspaceId, existingFolder, owner.userId])
    for (const [id, code, folderId, category] of [
      [legacyWithFolder, 'previous-folder', existingFolder, '不同的旧分类'],
      [legacyUnfiled, 'used-to-be-unfiled', null, 'Café'],
      [equivalentUnfiled, 'same-legacy-category', null, 'CAFE\u0301'],
    ]) {
      await tx.rows('INSERT INTO experts (workspace_id, id, owner_id, code, version, folder_id) VALUES ($1, $2, $3, $4, 1, $5)',
        [owner.workspaceId, id, owner.userId, code, folderId])
      await tx.rows(`
        INSERT INTO expert_revisions (workspace_id, expert_id, version, name, description, category, instruction, skill_ids, plugin_ids)
        VALUES ($1, $2, 1, $3, '', $4, '核对资料', ARRAY[]::text[], ARRAY[]::text[])
      `, [owner.workspaceId, id, code, category])
    }
  })
  await store.close()
  store = await openStore({ dataDir })

  const experts = store.expertManagement
  const folders = await experts.listFolders(member)
  assert.equal(folders.length, 3)
  assert.deepEqual(folders.find(({ id }) => id === existingFolder), { id: existingFolder, name: '研发协作', canManage: false })
  assert.equal((await experts.detail(member, presetId)).folderId, existingFolder)
  assert.equal((await experts.detail(member, legacyWithFolder)).folderId, existingFolder)
  assert.equal((await experts.detail(member, legacyWithFolder)).category, '研发协作')
  const assigned = await experts.detail(member, legacyUnfiled)
  assert.equal(assigned.category.toLowerCase(), 'café')
  assert.equal((await experts.detail(member, equivalentUnfiled)).folderId, assigned.folderId)
})

test('serializes deletion with concurrent expert assignment', async (t) => {
  const store = await openStore({})
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(owner)
  const experts = store.expertManagement
  const category = await experts.createFolder(owner, { name: '项目立项' })
  const [removed, created] = await Promise.allSettled([
    experts.removeFolder(owner, category.id),
    experts.create(owner, { ...input, folderId: category.id }),
  ])
  assert.equal(removed.status, 'fulfilled')
  if (created.status === 'fulfilled') {
    assert.equal((await experts.detail(owner, created.value.id)).folderId, null)
  } else {
    assert.ok(matchesCode('NOT_FOUND')(created.reason))
    assert.ok(!(await experts.list(owner)).some(expert => expert.code === input.code))
  }
})
