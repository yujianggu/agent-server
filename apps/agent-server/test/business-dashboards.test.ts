import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { businessDashboardFolderSchema, businessDashboardReportSchema } from '@agent-server/protocol'
import { expect, test, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { createAgentServer } from '../src/server.js'
import { returnPath } from '../src/transport/http/auth-boundary.js'

const endpoint = '/api/v1/business-dashboards'

async function setup(t: TestContext, databaseUrl?: string) {
  const admin = { userId: randomUUID() }
  const viewer = { userId: randomUUID() }
  const member = { userId: randomUUID() }
  const actors = { admin, viewer, member }
  const database = await openDatabase({ databaseUrl })
  const store = new Store(database)
  const app = createAgentServer({
    store, provider: new MockProvider(), businessDashboardAdminUserIds: [admin.userId],
    identity(request) { return actors[request.headers.authorization as keyof typeof actors] ?? null },
  })
  t.onTestFinished(async () => {
    try {
      if (databaseUrl && databaseUrl !== 'sqlite::memory:') {
        const actorIds = Object.values(actors).map(({ userId }) => userId)
        await database.transaction(async tx => {
          await tx.run('DELETE FROM business_dashboard_reports WHERE created_by_user_id IN ($1, $2, $3)', actorIds)
          await tx.run('DELETE FROM business_dashboard_folders WHERE created_by_user_id IN ($1, $2, $3)', actorIds)
        })
      }
    } finally {
      await app.close()
    }
  })
  for (const actor of Object.values(actors)) await store.ensureLocalActor(actor)
  const origin = await app.start(0)
  return { admin, member, database, request(path = '', method = 'GET', body?: object, user = 'admin', key = randomUUID()) {
    return fetch(origin + endpoint + path, {
      method, headers: { Authorization: user, 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } }
}

const engines = [
  { name: 'PGlite', url: undefined },
  ...(isBuiltin('node:sqlite') ? [{ name: 'SQLite', url: 'sqlite::memory:' }] : []),
  ...(process.env.TEST_DATABASE_URL ? [{ name: 'external', url: process.env.TEST_DATABASE_URL }] : []),
]

test.for(engines)('uses decimal primary keys for dashboard folders and reports ($name)', async ({ url }, t) => {
  const { database, request } = await setup(t, url)
  const created = await request('/reports', 'POST', { name: '主键报表', embedUrl: 'https://bi.example/report' })
  expect(created.status).toBe(201)
  const { data } = await created.json() as { data: { id: string; folderId: string } }
  expect(data.id).toMatch(/^[1-9]\d*$/)
  expect(data.folderId).toMatch(/^[1-9]\d*$/)
  const legacy = randomUUID()
  await database.transaction(tx => tx.run(`INSERT INTO business_dashboard_legacy_ids (resource_type, legacy_id, report_id)
    VALUES ('report', $1, CAST($2 AS BIGINT))`, [legacy, data.id]))
  expect(await (await request(`/reports/${legacy}`)).json()).toMatchObject({ data: { id: data.id } })
  expect((await request(`/reports/${legacy}`, 'GET', undefined, 'viewer')).status).toBe(200)
  expect(await (await request(`/reports/${legacy}/pin`, 'PUT', { pinned: true })).json()).toMatchObject({ data: { id: data.id, pinned: true } })
  expect(await (await request()).json()).toMatchObject({ data: { pinnedReportIds: [data.id] } })
})

test.for(engines)('allows active members to add reports without granting management access ($name)', async ({ url }, t) => {
  const { member, database, request } = await setup(t, url)
  const input = { name: '生产效率', embedUrl: 'https://bi.example/embed/quality' }
  const create = (body: object, key = randomUUID()) => request('/reports', 'POST', body, 'member', key)
  expect((await request('/reports', 'POST', input, 'guest')).status).toBe(401)
  expect((await create({ ...input, embedUrl: 'http://bi.example/view' })).status).toBe(400)
  expect((await create({ ...input, workspaceId: 'obsolete' })).status).toBe(400)

  const key = randomUUID()
  const [first, second] = await Promise.all([create(input, key), create({ ...input, name: '交付效率' })])
  expect(first.status).toBe(201)
  expect(second.status).toBe(201)
  const report = businessDashboardReportSchema.parse((await first.json() as { data: unknown }).data)
  expect(await second.json()).toMatchObject({ data: { folderId: report.folderId } })
  expect(await (await create(input, key)).json()).toMatchObject({ data: report })
  const directory = await request('', 'GET', undefined, 'member')
  expect(await directory.json()).toMatchObject({ data: { canManage: false, folders: [
    { id: report.folderId, name: '默认目录', reports: expect.arrayContaining([report]) },
  ] } })
  const folders = await database.transaction(tx => tx.rows('SELECT created_by_user_id FROM business_dashboard_folders WHERE created_by_user_id = $1', [member.userId]))
  expect(folders).toEqual([{ created_by_user_id: member.userId }])
  const reports = await database.transaction(tx => tx.rows('SELECT created_by_user_id FROM business_dashboard_reports WHERE created_by_user_id = $1', [member.userId]))
  expect(reports).toEqual([{ created_by_user_id: member.userId }, { created_by_user_id: member.userId }])

  const sharedFolder = await request('/folders', 'POST', { name: '平台共享目录' })
  const { id: sharedFolderId } = businessDashboardFolderSchema.parse((await sharedFolder.json() as { data: unknown }).data)
  expect((await create({ ...input, folderId: sharedFolderId })).status).toBe(201)
  expect((await create({ ...input, folderId: report.folderId, name: '指定目录报表' })).status).toBe(201)
  expect((await request('/reports/' + report.id, 'PUT', { ...input, folderId: report.folderId }, 'member')).status).toBe(403)
  expect((await request('/reports/' + report.id, 'DELETE', undefined, 'member')).status).toBe(403)
  expect((await request('/folders', 'POST', { name: '手动目录' }, 'member')).status).toBe(403)
  expect((await request('/folders/' + report.folderId, 'PUT', { name: '手动目录' }, 'member')).status).toBe(403)
  expect((await request('/folders/' + report.folderId, 'DELETE', undefined, 'member')).status).toBe(403)
  expect((await request('/reports/' + report.id, 'PUT', input)).status).toBe(400)
  await database.transaction(tx => tx.run('UPDATE users SET active = false WHERE user_id = $1',
    [member.userId]))
  expect((await create(input)).status).toBe(403)
})

test.for(engines)('lists, moves, edits and removes shared platform reports ($name)', async ({ url }, t) => {
  const { request } = await setup(t, url)
  expect((await request('', 'GET', undefined, 'guest')).status).toBe(401)
  const response = await request()
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('x-frame-options')).toBe('DENY')
  expect(await response.json()).toMatchObject({ data: { canManage: true, folders: [] } })
  expect((await request('/folders', 'POST', { name: '无权限' }, 'member')).status).toBe(403)
  expect((await request('/folders', 'POST', { name: '品质\u0000' })).status).toBe(400)
  const key = randomUUID()
  const first = await request('/folders', 'POST', { name: '品质' }, 'admin', key)
  expect(first.status).toBe(201)
  const folder = businessDashboardFolderSchema.parse((await first.json() as { data: unknown }).data)
  expect(await (await request('/folders', 'POST', { name: '品质' }, 'admin', key)).json()).toMatchObject({ data: folder })
  expect((await request('/folders', 'POST', { name: '不同名称' }, 'admin', key)).status).toBe(409)
  const targetResponse = await request('/folders', 'POST', { name: '效率' })
  const target = businessDashboardFolderSchema.parse((await targetResponse.json() as { data: unknown }).data)
  const input = { folderId: folder.id, name: '生产合格率', embedUrl: 'https://bi.example/embed/quality' }
  expect((await request('/reports', 'POST', { ...input, embedUrl: 'http://bi.example/view' })).status).toBe(400)
  const created = await request('/reports', 'POST', input)
  expect(created.status).toBe(201)
  const report = businessDashboardReportSchema.parse((await created.json() as { data: unknown }).data)
  const memberDirectory = await request('', 'GET', undefined, 'member')
  expect(await memberDirectory.json()).toMatchObject({ data: { canManage: false, folders: expect.arrayContaining([
    { ...folder, reports: [{ ...input, id: report.id }] }, { ...target, reports: [] },
  ]) } })
  expect(await (await request('', 'GET', undefined, 'viewer')).json()).toMatchObject({ data: { folders: expect.arrayContaining([{ ...folder, reports: expect.any(Array) }]) } })
  expect((await request('/reports/' + report.id, 'PUT', input, 'member')).status).toBe(403)
  expect((await request('/reports/' + report.id, 'DELETE', undefined, 'viewer')).status).toBe(403)
  const blocked = await request('/folders/' + folder.id, 'DELETE')
  expect(blocked.status).toBe(409)
  expect(await blocked.json()).toMatchObject({ error: { code: 'DASHBOARD_FOLDER_NOT_EMPTY' } })
  const renamed = { name: '质量报表' }
  expect(await (await request('/folders/' + folder.id, 'PUT', renamed)).json()).toMatchObject({ data: { id: folder.id, ...renamed } })
  const moved = { ...input, folderId: target.id, name: '产线合格率' }
  expect(await (await request('/reports/' + report.id, 'PUT', moved)).json()).toMatchObject({ data: { id: report.id, ...moved } })
  expect((await request('/folders/' + folder.id, 'DELETE')).status).toBe(200)
  expect((await request('/reports/' + report.id, 'DELETE')).status).toBe(200)
  expect((await request('/folders/' + target.id, 'DELETE')).status).toBe(200)
  expect(await (await request()).json()).toMatchObject({ data: { folders: [] } })
})

test.for(engines)('keeps dashboard pins private to each user and removes pins with their reports ($name)', async ({ url }, t) => {
  const { member, database, request } = await setup(t, url)
  const folderResponse = await request('/folders', 'POST', { name: '品質' })
  const folder = businessDashboardFolderSchema.parse((await folderResponse.json() as { data: unknown }).data)
  const createReport = async (name: string) => {
    const response = await request('/reports', 'POST', { folderId: folder.id, name, embedUrl: 'https://bi.example/embed/quality' })
    expect(response.status).toBe(201)
    return businessDashboardReportSchema.parse((await response.json() as { data: unknown }).data)
  }
  const first = await createReport('生产合格率')
  const second = await createReport('交付达成率')
  const pin = (id: string, pinned: boolean, actor = 'member') => request('/reports/' + id + '/pin', 'PUT', { pinned }, actor)
  const pins = async (actor = 'member') => {
    const response = await request('', 'GET', undefined, actor)
    expect(response.status).toBe(200)
    return (await response.json() as { data: { pinnedReportIds: string[] } }).data.pinnedReportIds
  }

  expect(await pins()).toEqual([])
  expect((await pin(first.id, true, 'guest')).status).toBe(401)
  expect((await pin(randomUUID(), true)).status).toBe(404)
  expect((await request('/reports/' + first.id + '/pin', 'PUT', { pinned: 'true' }, 'member')).status).toBe(400)
  expect(await (await pin(first.id, true)).json()).toMatchObject({ data: { id: first.id, pinned: true } })
  expect((await pin(second.id, true)).status).toBe(200)
  expect((await pin(first.id, true)).status).toBe(200)
  expect(await pins()).toEqual([second.id, first.id])
  expect(await pins('admin')).toEqual([])
  expect(await pins('viewer')).toEqual([])

  expect(await (await pin(first.id, false)).json()).toMatchObject({ data: { id: first.id, pinned: false } })
  expect((await pin(first.id, false)).status).toBe(200)
  expect(await pins()).toEqual([second.id])
  expect((await request('/reports/' + second.id, 'DELETE')).status).toBe(200)
  expect(await pins()).toEqual([])
  const storedPins = await database.transaction(tx => tx.rows('SELECT report_id FROM business_dashboard_pins WHERE user_id = $1', [member.userId]))
  expect(storedPins).toHaveLength(0)
})

test('management remains unavailable after the administrator is deactivated', async (t) => {
  const { admin, database, request } = await setup(t)
  await database.transaction(tx => tx.run('UPDATE users SET active = false WHERE user_id = $1',
    [admin.userId]))
  expect((await request()).status).toBe(403)
  expect((await request('/folders', 'POST', { name: '已停用' })).status).toBe(403)
  expect((await request('/reports/' + randomUUID() + '/pin', 'PUT', { pinned: true })).status).toBe(403)
})

test('accepts a dashboard deep link as an authentication return path', () => {
  const path = '/business-dashboards/c7ccdb1b-b5d4-417e-ab77-fd4deb3dbcd7'
  expect(returnPath(path)).toBe(path)
})
