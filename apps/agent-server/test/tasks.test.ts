import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ConversationDetail, ScheduledTask, TaskDetail, TaskInput, TaskRun } from '@agent-server/protocol'
import { expect, test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { openStore, Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { createAgentServer } from '../src/server.js'

const input: TaskInput = {
  name: '  项目日报  ', prompt: '  整理今日项目进展  ', frequency: 'daily',
  startAt: '2040-03-10T14:00:00.000Z', timeZone: 'America/New_York',
}

test('the local worker handles both accounts’ queued chats and schedules as each owner', async t => {
  const owner = { userId: randomUUID() }
  const other = { userId: randomUUID() }
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(other)
  await store.ensureLocalActor(owner)
  const otherTask = await store.schedules.create(other, 'other-task', input)
  const ownTask = await store.schedules.create(owner, 'own-task', input)
  const body = { providerId: 'codex' as const, text: 'Test shared worker' }
  const otherTurn = await store.submit(other, 'other-turn', body)
  const own = await store.submit(owner, 'own-turn', body)
  const workerId = randomUUID()
  const jobs = [await store.claim(workerId, 30_000), await store.claim(workerId, 30_000)]
  expect(jobs).toEqual(expect.arrayContaining([
    expect.objectContaining({ turnId: own.turnId, userId: owner.userId }),
    expect.objectContaining({ turnId: otherTurn.turnId, userId: other.userId }),
  ]))
  expect(await store.claim(workerId, 30_000)).toBeNull()
  await database.transaction(tx => tx.run('UPDATE execution_jobs SET lease_until = $1 WHERE turn_id IN ($2, $3)',
    [new Date(0), own.turnId, otherTurn.turnId]))
  await store.recover()
  const recovered = [await store.claim(workerId, 30_000), await store.claim(workerId, 30_000)]
  expect(new Set(recovered.map(job => job?.turnId))).toEqual(new Set([own.turnId, otherTurn.turnId]))

  const dueAt = new Date('2040-03-10T14:10:00.000Z')
  expect(await store.schedules.dispatchNext(dueAt)).toBe(true)
  expect(await store.schedules.dispatchNext(dueAt)).toBe(true)
  expect(await store.schedules.dispatchNext(dueAt)).toBe(false)
  expect((await store.schedules.detail(other, otherTask.id)).runs).toHaveLength(1)
  expect((await store.schedules.detail(owner, ownTask.id)).runs).toHaveLength(1)
})

test('manages personal tasks, runs them in their own conversation and retains a single idempotent run', async (t) => {
  const owner = { userId: randomUUID() }
  const member = { userId: randomUUID() }
  const root = await mkdtemp(join(tmpdir(), 'agent-tasks-'))
  const database = await openDatabase({})
  const store = new Store(database)
  const app = createAgentServer({
    store, webRoot: root, pollMs: 20, provider: new MockProvider({ delayMs: 5 }),
    identity: (request) => [owner, member].find(
      (actor) => actor.userId === request.headers['x-test-user'],
    ) ?? null,
  })
  t.onTestFinished(async () => {
    try { await app.close() } finally { await rm(root, { recursive: true, force: true }) }
  })
  await writeFile(join(root, 'index.html'), 'Agent Server')
  for (const actor of [owner, member]) await store.ensureLocalActor(actor)
  const origin = await app.start(0)

  function request(path: string, { method = 'GET', body, key, actor = owner }: {
    method?: string; body?: object; key?: string; actor?: typeof owner
  } = {}) {
    return fetch(origin + '/api/v1' + path, {
      method,
      headers: {
        'x-test-user': actor.userId,
        ...(body && { 'Content-Type': 'application/json' }), ...(key && { 'Idempotency-Key': key }),
      },
      body: body && JSON.stringify(body),
    })
  }
  async function data<T>(pending: Promise<Response>, status = 200): Promise<T> {
    const response = await pending
    assert.equal(response.status, status, response.status === status ? undefined : await response.text())
    return (await response.json() as { data: T }).data
  }

  assert.equal((await fetch(origin + '/api/v1/tasks')).status, 401)
  const key = randomUUID()
  assert.equal((await request('/tasks', { body: input, method: 'POST' })).status, 400)
  assert.equal((await request('/tasks', { body: { ...input, timeZone: 'Mars/Olympus' }, method: 'POST', key })).status, 400)
  assert.equal((await request('/tasks', { body: { ...input, startAt: '2020-01-01T00:00:00Z', frequency: 'once' }, method: 'POST', key })).status, 400)
  const created = await data<ScheduledTask>(request('/tasks', { body: input, method: 'POST', key }), 201)
  assert.match(created.id, /^[1-9]\d*$/)
  assert.equal(created.name, '项目日报')
  assert.equal(created.prompt, '整理今日项目进展')
  assert.equal(created.status, 'enabled')
  assert.equal(created.nextRunAt, input.startAt)
  assert.deepEqual(await data(request('/tasks', { body: input, method: 'POST', key }), 201), created)
  assert.equal((await request('/tasks', { body: { ...input, name: '其他任务' }, method: 'POST', key })).status, 409)

  const path = '/tasks/' + created.id
  const legacyId = randomUUID()
  await database.transaction(tx => tx.run(`INSERT INTO scheduled_task_legacy_ids (legacy_task_id, task_id)
    VALUES ($1, CAST($2 AS BIGINT))`, [legacyId, created.id]))
  const legacyPath = '/tasks/' + legacyId
  assert.equal((await fetch(origin + '/tasks')).status, 200)
  assert.equal((await fetch(origin + path)).status, 200)
  assert.equal((await fetch(origin + legacyPath)).status, 200)
  assert.deepEqual(await data<TaskDetail>(request(legacyPath)), { task: created, runs: [] })
  assert.deepEqual(await data(request('/tasks')), [created])
  assert.equal((await request(path, { method: 'DELETE' })).status, 404)
  assert.deepEqual(await data(request('/tasks', { actor: member })), [])
  assert.equal((await request(path, { actor: member })).status, 404)
  assert.equal((await request(legacyPath, { actor: member })).status, 404)
  assert.equal((await request(path, { actor: member, method: 'PATCH', body: { status: 'paused' } })).status, 404)
  assert.equal((await request(path + '/run', { actor: member, method: 'POST', key })).status, 404)
  assert.equal((await request('/conversations/' + created.conversationId, { actor: member })).status, 404)
  const conversation = '/conversations/' + created.conversationId
  const empty = await data<ConversationDetail>(request(conversation))
  assert.deepEqual(empty.messages, [])
  assert.equal(empty.conversation.title, '项目日报')
  assert.equal(empty.conversation.projectId, (await store.personalProject(owner)).id)
  assert.equal(empty.conversation.projectName, '个人聊天')

  const paused = await data<ScheduledTask>(request(path, { method: 'PATCH', body: { status: 'paused' } }))
  assert.equal(paused.status, 'paused')
  assert.equal(paused.nextRunAt, null)
  const edited = await data<ScheduledTask>(request(legacyPath, { method: 'PATCH', body: { ...input, name: '研发日报' } }))
  assert.equal(edited.id, created.id)
  assert.equal(edited.status, 'paused')
  assert.equal((await data<ConversationDetail>(request(conversation))).conversation.title, '研发日报')
  const manual = () => data<TaskRun>(request(path + '/run', { method: 'POST', key }), 202)
  assert.equal((await request(path + '/run', { method: 'POST', key, body: { prompt: '覆盖说明' } })).status, 400)
  const [first, replay] = await Promise.all([manual(), data<TaskRun>(request(legacyPath + '/run', { method: 'POST', key }), 202)])
  assert.deepEqual(first, replay)
  assert.equal(first.trigger, 'manual')
  await expect.poll(async () => (await data<TaskDetail>(request(path))).runs[0]?.status).toBe('completed')
  assert.equal((await data<TaskDetail>(request(path))).task.status, 'paused')
  assert.deepEqual((await data<ConversationDetail>(request(conversation))).messages.map((message) => message.role), ['user', 'assistant'])

  const resumed = await data<ScheduledTask>(request(path, { method: 'PATCH', body: { status: 'enabled' } }))
  assert.equal(resumed.nextRunAt, input.startAt)
})

test('claiming an overdue schedule is atomic, follows local wall time and persists across reopen', async (t) => {
  const actor = { userId: randomUUID() }
  const root = await mkdtemp(join(tmpdir(), 'agent-tasks-restart-'))
  const dataDir = join(root, 'db')
  let store = await openStore({ dataDir })
  t.onTestFinished(async () => {
    try { await store.close() } finally { await rm(root, { recursive: true, force: true }) }
  })
  await store.ensureLocalActor(actor)
  const task = await store.schedules.create(actor, randomUUID(), input)
  const due = new Date('2040-03-13T15:00:00.000Z')
  const busy = await store.submit(actor, randomUUID(), { text: '插入会话的消息' }, task.conversationId)
  assert.equal(await store.schedules.dispatchNext(due), false)
  await store.stop(actor, task.conversationId, busy.turnId)
  const claimed = await Promise.all([store.schedules.dispatchNext(due), store.schedules.dispatchNext(due)])
  assert.equal(claimed.filter(Boolean).length, 1)
  await store.close()
  store = await openStore({ dataDir })
  const { task: persisted, runs } = await store.schedules.detail(actor, task.id)
  assert.equal(persisted.nextRunAt, '2040-03-14T13:00:00.000Z')
  assert.equal(runs.length, 1)
  assert.equal(runs[0]?.trigger, 'scheduled')
  assert.equal(runs[0]?.status, 'queued')
  assert.equal((await store.detail(actor, task.conversationId, 10)).messages.at(-1)?.text, task.prompt)
})

test('weekly tasks do not repeat the first occurrence when clocks fall back', async (t) => {
  const store = await openStore()
  t.onTestFinished(() => store.close())
  const actor = { userId: randomUUID() }
  await store.ensureLocalActor(actor)
  // 01:30 occurs twice locally on this Sunday. The submitted instant is the first one.
  const startAt = '2040-11-04T05:30:00.000Z'
  const task = await store.schedules.create(actor, randomUUID(), { ...input, startAt, frequency: 'weekly' })
  assert.equal(await store.schedules.dispatchNext(new Date(startAt)), true)
  assert.equal((await store.schedules.detail(actor, task.id)).task.nextRunAt, '2040-11-11T06:30:00.000Z')
})

test('a run reflects the latest conversation retry without creating another history entry', async (t) => {
  const store = await openStore()
  t.onTestFinished(() => store.close())
  const actor = { userId: randomUUID() }
  await store.ensureLocalActor(actor)
  const task = await store.schedules.create(actor, randomUUID(), input)
  const run = await store.schedules.run(actor, task.id, randomUUID())

  const failed = await store.claim('worker', 10_000)
  assert.equal(failed?.turnId, run.turnId)
  assert.ok(failed)
  await store.finish(failed, 'failed', 'PROVIDER_UNAVAILABLE')
  assert.deepEqual((await store.schedules.detail(actor, task.id)).runs, [{ ...run, status: 'failed' }])

  const retry = await store.submit(actor, randomUUID(), { retryOfTurnId: run.turnId }, task.conversationId)
  const queued = { ...run, turnId: retry.turnId }
  assert.deepEqual((await store.schedules.detail(actor, task.id)).runs, [queued])

  const restarted = await store.claim('worker', 10_000)
  assert.equal(restarted?.turnId, retry.turnId)
  assert.ok(restarted)
  await store.finish(restarted, 'completed')
  assert.deepEqual((await store.schedules.detail(actor, task.id)).runs, [{ ...queued, status: 'completed' }])
})

test('server worker runs a single occurrence when due and respects deactivated accounts', async (t) => {
  const database = await openDatabase({})
  const store = new Store(database)
  const actor = { userId: randomUUID() }
  const disabled = { userId: randomUUID() }
  const app = createAgentServer({ store, provider: new MockProvider({ delayMs: 5 }), identity: () => actor, pollMs: 20 })
  t.onTestFinished(() => app.close())
  await store.ensureLocalActor(actor)
  await store.ensureLocalActor(disabled)
  const occurrence: TaskInput = { ...input, startAt: new Date(Date.now() + 950).toISOString(), frequency: 'once', timeZone: 'UTC' }
  const activeTask = await store.schedules.create(actor, randomUUID(), occurrence)
  const disabledTask = await store.schedules.create(disabled, randomUUID(), occurrence)
  await database.transaction((tx) => tx.rows('UPDATE users SET active = false WHERE user_id = $1', [disabled.userId]))
  await app.start(0)
  await expect.poll(async () => (await store.schedules.detail(actor, activeTask.id)).runs[0]?.status, { timeout: 5000 }).toBe('completed')
  const finished = await store.schedules.detail(actor, activeTask.id)
  assert.equal(finished.task.status, 'completed')
  assert.equal(finished.task.nextRunAt, null)
  assert.equal(await store.schedules.dispatchNext(), false)
  const disabledRuns = await database.transaction((tx) => tx.rows('SELECT 1 FROM scheduled_task_runs WHERE task_id = $1', [disabledTask.id]))
  assert.deepEqual(disabledRuns, [])
})
