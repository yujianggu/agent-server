import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { businessSystemDirectorySchema } from '@agent-server/protocol'
import { test, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { createAgentServer } from '../src/server.js'

const route = '/api/v1/business-systems'

async function start(t: TestContext) {
  const owner = { workspaceId: randomUUID(), userId: randomUUID() }
  const other = { workspaceId: randomUUID(), userId: owner.userId }
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  const store = new Store(database, owner.userId)
  const app = createAgentServer({
    store, provider: new MockProvider(),
    identity(request) {
      if (request.headers.authorization === 'Test east') return owner
      if (request.headers.authorization === 'Test west') return other
      return null
    },
  })
  t.onTestFinished(() => app.close())
  await store.ensureLocalActor(owner)
  await store.ensureLocalActor(other)
  const origin = await app.start(0)
  return { database, owner, other, request(region?: 'east' | 'west', path = route, method = 'GET') {
    return fetch(origin + path, { method, headers: region ? { Authorization: `Test ${region}` } : undefined })
  } }
}

async function read(response: Response) {
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const body = await response.json() as { success: boolean; data: unknown }
  assert.equal(body.success, true)
  return businessSystemDirectorySchema.parse(body.data)
}

test('reads active workspace categories and systems directly from published rows', async (t) => {
  const { database, owner, other, request } = await start(t)
  assert.deepEqual(await read(await request('east')), { categories: [] })

  await database.transaction(async (tx) => {
    await tx.rows(`
      INSERT INTO business_system_categories (workspace_id, category_id, name, sort_order, enabled) VALUES
        ($1, 'quality', '质量管理', NULL, true),
        ($1, 'safety', '安全管理', 10, true),
        ($1, 'draft', '草稿分类', 0, false),
        ($1, 'empty', '空分类', 20, true),
        ($2, 'safety', '西区目录', 5, true)
    `, [owner.workspaceId, other.workspaceId])
    await tx.rows(`
      INSERT INTO business_systems
        (workspace_id, system_id, category_id, name, description, product_owner_name, technical_owner_name, url, sort_order, enabled) VALUES
        ($1, 'inspection', 'quality', '质量巡检', '检查计划', '林雨桐', '周明远', 'https://quality.example/inspection', 5, true),
        ($1, 'hazard-b', 'safety', 'A 隐患', '', NULL, '   ', 'javascript:alert(1)', 20, true),
        ($1, 'hazard-a', 'safety', 'A 隐患', NULL, NULL, NULL, 'http://safety.example/hazards', 20, true),
        ($1, 'risk', 'safety', 'B 风险', NULL, NULL, NULL, NULL, 20, true),
        ($1, 'permit', 'safety', 'C 作业许可', NULL, NULL, NULL, NULL, 1, true),
        ($1, 'off', 'safety', '已下线系统', NULL, NULL, NULL, NULL, 1, false),
        ($1, 'draft', 'draft', '未发布分类内系统', NULL, NULL, NULL, NULL, 1, true),
        ($2, 'hazard-a', 'safety', '西区隐患', NULL, NULL, NULL, NULL, 1, true)
    `, [owner.workspaceId, other.workspaceId])
  })

  const blankDetails = { description: null, productOwnerName: null, technicalOwnerName: null, url: null }
  assert.deepEqual(await read(await request('east', `${route}?workspaceId=${other.workspaceId}`)), { categories: [
    { id: 'safety', name: '安全管理', systems: [
      { id: 'permit', name: 'C 作业许可', ...blankDetails },
      { id: 'hazard-a', name: 'A 隐患', ...blankDetails, url: 'http://safety.example/hazards' },
      { id: 'hazard-b', name: 'A 隐患', ...blankDetails },
      { id: 'risk', name: 'B 风险', ...blankDetails },
    ] },
    { id: 'quality', name: '质量管理', systems: [
      { id: 'inspection', name: '质量巡检', description: '检查计划', productOwnerName: '林雨桐', technicalOwnerName: '周明远', url: 'https://quality.example/inspection' },
    ] },
  ] })
  assert.deepEqual(await read(await request('west')), { categories: [
    { id: 'safety', name: '西区目录', systems: [{ id: 'hazard-a', name: '西区隐患', ...blankDetails }] },
  ] })

  await database.transaction(async (tx) => {
    await tx.rows("UPDATE business_systems SET product_owner_name = '许晨阳' WHERE workspace_id = $1 AND system_id = 'inspection'", [owner.workspaceId])
    await tx.rows("UPDATE business_system_categories SET enabled = false WHERE workspace_id = $1 AND category_id = 'safety'", [owner.workspaceId])
  })
  assert.deepEqual(await read(await request('east')), { categories: [
    { id: 'quality', name: '质量管理', systems: [
      { id: 'inspection', name: '质量巡检', description: '检查计划', productOwnerName: '许晨阳', technicalOwnerName: '周明远', url: 'https://quality.example/inspection' },
    ] },
  ] })
})

test('requires current workspace membership and exposes only GET', async (t) => {
  const { database, owner, request } = await start(t)
  assert.equal((await request()).status, 401)
  assert.deepEqual(await read(await request('east')), { categories: [] })
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    assert.equal((await request('east', route, method)).status, 404)
  }

  await database.transaction(async (tx) => {
    await tx.rows('UPDATE workspace_memberships SET active = false WHERE workspace_id = $1 AND user_id = $2', [owner.workspaceId, owner.userId])
  })
  assert.equal((await request('east')).status, 403)
  assert.deepEqual(await read(await request('west')), { categories: [] })
})
