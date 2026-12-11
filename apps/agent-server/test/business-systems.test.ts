import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { businessSystemDirectorySchema } from '@agent-server/protocol'
import { test, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { createAgentServer } from '../src/server.js'
import { withAuditUser } from '../src/audit-actor.js'

const route = '/api/v1/business-systems'

async function start(t: TestContext) {
  const owner = { userId: randomUUID() }
  const other = { userId: randomUUID() }
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  const store = new Store(database)
  const app = createAgentServer({
    store, provider: new MockProvider(),
    identity(request) {
      if (request.headers.authorization === 'Test one') return owner
      if (request.headers.authorization === 'Test two') return other
      return null
    },
  })
  t.onTestFinished(async () => {
    try {
      if (process.env.TEST_DATABASE_URL) {
        await database.transaction(async tx => {
          await tx.run('DELETE FROM business_systems WHERE created_by_user_id = $1', [owner.userId])
          await tx.run('DELETE FROM business_system_categories WHERE created_by_user_id = $1', [owner.userId])
        })
      }
    } finally {
      await app.close()
    }
  })
  await store.ensureLocalActor(owner)
  await store.ensureLocalActor(other)
  const origin = await app.start(0)
  return { database, owner, request(account?: 'one' | 'two', path = route, method = 'GET') {
    return fetch(origin + path, { method, headers: account ? { Authorization: `Test ${account}` } : undefined })
  } }
}

async function read(response: Response) {
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const body = await response.json() as { success: boolean; data: unknown }
  assert.equal(body.success, true)
  return businessSystemDirectorySchema.parse(body.data)
}

test('reads active platform categories and systems directly from published rows', async (t) => {
  const { database, owner, request } = await start(t)
  assert.deepEqual(await read(await request('one')), { categories: [] })

  await withAuditUser(owner.userId, () => database.transaction(async (tx) => {
    await tx.rows(`
      INSERT INTO business_system_categories (category_id, name, sort_order, enabled) VALUES
        ('quality', '质量管理', NULL, true),
        ('safety', '安全管理', 10, true),
        ('draft', '草稿分类', 0, false),
        ('empty', '空分类', 20, true)
    `)
    await tx.rows(`
      INSERT INTO business_systems
        (system_id, category_id, name, description, product_owner_name, technical_owner_name, url, sort_order, enabled) VALUES
        ('inspection', 'quality', '质量巡检', '检查计划', '林雨桐', '周明远', 'https://quality.example/inspection', 5, true),
        ('hazard-b', 'safety', 'A 隐患', '', NULL, '   ', 'javascript:alert(1)', 20, true),
        ('hazard-a', 'safety', 'A 隐患', NULL, NULL, NULL, 'http://safety.example/hazards', 20, true),
        ('risk', 'safety', 'B 风险', NULL, NULL, NULL, NULL, 20, true),
        ('permit', 'safety', 'C 作业许可', NULL, NULL, NULL, NULL, 1, true),
        ('off', 'safety', '已下线系统', NULL, NULL, NULL, NULL, 1, false),
        ('draft', 'draft', '未发布分类内系统', NULL, NULL, NULL, NULL, 1, true)
    `)
  }))

  const blankDetails = { description: null, productOwnerName: null, technicalOwnerName: null, url: null }
  const directory = { categories: [
    { id: 'safety', name: '安全管理', systems: [
      { id: 'permit', name: 'C 作业许可', ...blankDetails },
      { id: 'hazard-a', name: 'A 隐患', ...blankDetails, url: 'http://safety.example/hazards' },
      { id: 'hazard-b', name: 'A 隐患', ...blankDetails },
      { id: 'risk', name: 'B 风险', ...blankDetails },
    ] },
    { id: 'quality', name: '质量管理', systems: [
      { id: 'inspection', name: '质量巡检', description: '检查计划', productOwnerName: '林雨桐', technicalOwnerName: '周明远', url: 'https://quality.example/inspection' },
    ] },
  ] }
  assert.deepEqual(await read(await request('one')), directory)
  assert.deepEqual(await read(await request('two')), directory)

  await database.transaction(async (tx) => {
    await tx.rows("UPDATE business_systems SET product_owner_name = '许晨阳' WHERE system_id = 'inspection'")
    await tx.rows("UPDATE business_system_categories SET enabled = false WHERE category_id = 'safety'")
  })
  assert.deepEqual(await read(await request('one')), { categories: [
    { id: 'quality', name: '质量管理', systems: [
      { id: 'inspection', name: '质量巡检', description: '检查计划', productOwnerName: '许晨阳', technicalOwnerName: '周明远', url: 'https://quality.example/inspection' },
    ] },
  ] })
})

test('requires an active account and exposes only GET', async (t) => {
  const { database, owner, request } = await start(t)
  assert.equal((await request()).status, 401)
  assert.deepEqual(await read(await request('one')), { categories: [] })
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    assert.equal((await request('one', route, method)).status, 404)
  }

  await database.transaction(async (tx) => {
    await tx.rows('UPDATE users SET active = false WHERE user_id = $1', [owner.userId])
  })
  assert.equal((await request('one')).status, 403)
  assert.deepEqual(await read(await request('two')), { categories: [] })
})
