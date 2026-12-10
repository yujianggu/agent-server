import { randomUUID } from 'node:crypto'
import { homeWorkItemSchema, homeWorkItemsSchema } from '@agent-server/protocol'
import { z } from 'zod'
import { expect, test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { createAgentServer } from '../src/server.js'

test('persists personal work, isolates actors, validates input and records completion only once', async t => {
  const owner = { workspaceId: randomUUID(), userId: randomUUID() }
  const actors = {
    owner, colleague: { ...owner, userId: randomUUID() }, other: { ...owner, workspaceId: randomUUID() },
  }
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  const store = new Store(database)
  const app = createAgentServer({ store, provider: new MockProvider(), identity(req) {
    return actors[req.headers.authorization as keyof typeof actors] ?? null
  } })
  t.onTestFinished(() => app.close())
  for (const actor of Object.values(actors)) await store.ensureLocalActor(actor)
  const origin = await app.start(0)
  const call = (actor: string, body?: object, id?: string, key: string | null = randomUUID()) =>
    fetch(origin + '/api/v1/home/work-items' + (id ? '/' + id + '/complete' : ''), {
      method: body ? 'POST' : 'GET', headers: { authorization: actor, 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
  expect((await call('anonymous')).status).toBe(401)
  expect(await (await call('owner')).json()).toMatchObject({ data: { items: [] } })
  const input = { kind: 'issue', title: ' 制动踏板异响 ', summary: '试车记录', source: '巡检', reference: 'Q-301',
    task: '复核路试录音', dueDate: '2026-12-09' }
  const key = randomUUID()
  const created = await call('owner', input, undefined, key)
  expect(created.status).toBe(201)
  const envelope = z.object({ success: z.literal(true), data: homeWorkItemSchema })
  const { data: item } = envelope.parse(await created.json())
  expect(item).toMatchObject({ ...input, title: input.title.trim(), completedAt: null, completionNote: null })
  const [row] = await database.transaction(tx => tx.rows<{ id: string | number }>(
    'SELECT id FROM home_work_items WHERE workspace_id = $1 AND user_id = $2', [owner.workspaceId, owner.userId]))
  expect(item.id).toBe(String(row?.id))
  const legacyId = randomUUID()
  await database.transaction(tx => tx.run(`INSERT INTO home_work_item_legacy_ids
    (workspace_id, user_id, legacy_id, work_item_id) VALUES ($1, $2, $3, CAST($4 AS BIGINT))`,
  [owner.workspaceId, owner.userId, legacyId, item.id]))
  expect(await (await call('owner', input, undefined, key)).json()).toMatchObject({ data: item })
  expect((await call('owner', { ...input, title: '不同事项' }, undefined, key)).status).toBe(409)
  for (const actor of ['colleague', 'other']) {
    expect(await (await call(actor)).json()).toMatchObject({ data: { items: [] } })
    expect((await call(actor, { note: '完成' }, item.id)).status).toBe(404)
    expect((await call(actor, { note: '完成' }, legacyId)).status).toBe(404)
  }
  for (const bad of [{ kind: 'unknown' }, { summary: 'a\0b' }, { title: ' ' }, { dueDate: '2026-02-31' }, { task: undefined }, { userId: actors.other.userId }]) {
    expect((await call('owner', { ...input, ...bad })).status).toBe(400)
  }
  expect((await call('owner', { note: ' ' }, item.id)).status).toBe(400)
  expect((await call('owner', { note: 'a\0b' }, item.id)).status).toBe(400)
  expect((await call('owner', { note: '完成' }, '9223372036854775808')).status).toBe(400)
  const finished = await call('owner', { note: ' 已复核 ' }, legacyId.toUpperCase())
  expect(finished.status).toBe(200)
  const { data: completed } = envelope.parse(await finished.json())
  expect(completed).toMatchObject({ id: item.id, task: input.task, completionNote: '已复核', completedAt: expect.any(String) })
  expect(await (await call('owner', { note: '已复核' }, item.id)).json()).toMatchObject({ data: completed })
  expect((await call('owner', { note: '覆盖结果' }, item.id)).status).toBe(409)
  for (const kind of ['work-order', 'verification']) {
    const response = await call('owner', { kind, title: '测试' }, undefined, null)
    expect(response.status).toBe(201)
    const { data } = envelope.parse(await response.json())
    expect((await call('owner', { note: '完成' }, data.id)).status).toBe(409)
  }
  const list = z.object({ data: homeWorkItemsSchema }).parse(await (await call('owner')).json())
  expect(list.data.items).toEqual([expect.objectContaining({ kind: 'verification' }),
    expect.objectContaining({ kind: 'work-order' }), completed])
  await database.transaction(tx => tx.run(
    'UPDATE workspace_memberships SET active = false WHERE workspace_id = $1 AND user_id = $2', [owner.workspaceId, owner.userId]))
  expect((await call('owner')).status).toBe(403)
  expect((await call('owner', input)).status).toBe(403)
  expect((await call('owner', { note: '完成' }, item.id)).status).toBe(403)
})
