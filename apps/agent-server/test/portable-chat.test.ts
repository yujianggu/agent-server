import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { test } from 'vitest'
import { type Database, openDatabase } from '../src/adapters/persistence/database.js'
import { type Actor, Store } from '../src/adapters/persistence/index.js'

const databases = [
  ...(isBuiltin('node:sqlite') ? [{ name: 'SQLite', databaseUrl: 'sqlite::memory:' }] : []),
  { name: 'PGlite', databaseUrl: undefined },
  ...(process.env.TEST_DATABASE_URL ? [{ name: 'external', databaseUrl: process.env.TEST_DATABASE_URL }] : []),
]

async function claimProjectTurn(store: Store, actor: Actor, db: Database) {
  const project = { id: randomUUID(), name: '测试项目' }
  await store.ensureLocalActor(actor, [project])
  await store.ensureLocalActor(actor, [project])
  assert.deepEqual(await store.projects(actor), [project])
  await db.transaction(tx => tx.run('UPDATE users SET display_name = $2 WHERE user_id = $1', [actor.userId, '张宁']))
  const projectKeys = await db.transaction(tx => tx.rows(
    'SELECT id, project_id FROM projects WHERE (workspace_id, project_id) = ($1, $2)', [actor.workspaceId, project.id],
  ))
  assert.equal(projectKeys[0]?.project_id, project.id)
  assert.match(String(projectKeys[0]?.id), /^[1-9]\d*$/)

  const fileRefs = Array.from({ length: 2 }, () => ({ kind: 'attachment' as const, id: randomUUID() }))
  const input = { text: '测试 100%', providerId: 'codex' as const, projectId: project.id, modelId: 'test-model', fileRefs }
  const [initial, replay] = await Promise.all([store.submit(actor, 'chat', input), store.submit(actor, 'chat', input)])
  assert.deepEqual(initial, replay)
  const { conversationId: id, turnId } = initial
  const detail = await store.detail(actor, id, 10)
  assert.equal(detail.conversation.id, id)
  assert.equal(detail.activeTurn?.id, turnId)
  assert.equal(detail.messages[0]?.id, initial.messageId)
  assert.deepEqual(detail.messages[0]?.fileRefs, fileRefs)
  const [keys] = await db.transaction(tx => tx.rows(`
    SELECT c.id AS chat_key, t.id AS turn_key, m.id AS message_key
    FROM conversations c JOIN turns t ON t.conversation_id = c.conversation_id
    JOIN messages m ON m.message_id = t.user_message_id
    WHERE (c.conversation_id, t.turn_id, m.message_id) = ($1, $2, $3)
  `, [id, turnId, initial.messageId]))
  assert.ok(keys)
  for (const value of Object.values(keys)) assert.match(String(value), /^[1-9]\d*$/)
  const claims = await Promise.all([store.claim('worker1', 30_000), store.claim('worker2', 30_000)])
  assert.equal(claims.filter(Boolean).length, 1)
  const stale = claims.find(Boolean)!
  await db.transaction(tx => tx.rows('UPDATE execution_jobs SET lease_until = $2 WHERE turn_id = $1', [turnId, new Date(0)]))
  assert.equal(await store.renew(stale, 30_000), null)
  await store.recover()
  const job = (await store.claim('worker', 30_000))!
  assert.ok(job.leaseVersion > stale.leaseVersion)
  assert.deepEqual(job.fileRefs, fileRefs)
  assert.deepEqual(job.scopeNames, { user: '张宁', project: project.name })
  assert.equal(job.modelId, input.modelId)
  assert.equal(await store.renew(job, 30_000), 'running')
  return { id, turnId, job, stale }
}

async function runProjectChat(store: Store, actor: Actor, db: Database) {
  const { id, turnId, job, stale } = await claimProjectTurn(store, actor, db)
  const thread = randomUUID()
  await store.bindThread(job, thread)
  await store.bindThread(job, thread)
  await assert.rejects(store.bindThread(job, randomUUID()), { code: 'PROVIDER_THREAD_CONFLICT' })
  await store.beginDispatch(job)
  const providerTurn = randomUUID()
  await store.bindTurn(job, providerTurn)
  await store.bindTurn(job, providerTurn)
  await assert.rejects(store.bindTurn(job, randomUUID()), { code: 'PROVIDER_TURN_CONFLICT' })
  await store.finish(stale, 'failed', 'LEASE_LOST')
  await store.delta(job, '回答')
  await store.delta(job, '内容')
  await db.transaction(tx => tx.rows('UPDATE execution_jobs SET lease_until = $2 WHERE turn_id = $1', [turnId, new Date(0)]))
  const recovered = (await store.claim('worker', 30_000))!
  assert.deepEqual(recovered.recovery, { providerTurnId: providerTurn })
  assert.deepEqual(recovered.scopeNames, job.scopeNames)
  assert.equal(recovered.threadId, thread)
  await store.replace(recovered, '完整回答')
  await store.delta(job, '过期写入')
  await store.finish(recovered, 'completed')
  await store.setTurnFeedback(actor, id, turnId, 'helpful')
  const page = await store.messages(actor, id, undefined, 1)
  assert.equal(page.items[0]?.text, '完整回答')
  assert.equal(page.turns[0]?.feedback, 'helpful')
  assert.equal((await store.events(actor, id, 0)).at(-1)?.type, 'turn.feedback')
  await store.viewState(actor, id, { pinned: true })
  await store.viewState(actor, id, { archived: true })
  await store.viewState(actor, id, { archived: false })
  assert.equal((await store.list(actor, { limit: 5, q: '%', view: 'pinned' })).items[0]?.id, id)

  const next = await Promise.allSettled(['A', 'B'].map(text => store.submit(actor, text, { text }, id)))
  assert.equal(next.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(next.find(result => result.status === 'rejected')?.reason.code, 'TURN_ACTIVE')
  const continuation = (await store.claim('worker', 30_000))!
  assert.equal(continuation.threadId, thread)
  await store.finish(continuation, 'failed', 'PROVIDER_TURN_FAILED')
  const retry = await store.submit(actor, 'retry', { retryOfTurnId: continuation.turnId }, id)
  const retried = (await store.claim('worker', 30_000))!
  assert.equal(retried.turnId, retry.turnId)
  assert.equal(retried.userMessageId, continuation.userMessageId)
  await store.finish(retried, 'completed')
  return id
}

async function runScheduledTask(store: Store, actor: Actor) {
  const task = await store.schedules.create(actor, 'task', {
    name: '定时任务', prompt: '日报', frequency: 'daily', timeZone: 'America/New_York',
    startAt: '2040-03-10T14:00:00.000Z',
  })
  assert.equal((await store.detail(actor, task.conversationId, 1)).conversation.projectId, (await store.personalProject(actor)).id)
  const due = new Date(task.startAt)
  const dispatches = await Promise.all([store.schedules.dispatchNext(due), store.schedules.dispatchNext(due)])
  assert.equal(dispatches.filter(Boolean).length, 1)
  const detail = await store.schedules.detail(actor, task.id)
  assert.equal(detail.task.nextRunAt, '2040-03-11T13:00:00.000Z')
  assert.equal(detail.runs.length, 1)
  assert.equal(detail.runs[0]?.trigger, 'scheduled')
  await store.stop(actor, task.conversationId, detail.runs[0]!.turnId)
  await store.schedules.update(actor, task.id, { status: 'paused' })
  assert.equal((await store.schedules.list(actor))[0]?.nextRunAt, null)
  return task.conversationId
}

test.each(databases)('$name persists a complete project chat and runs scheduled tasks atomically', async ({ databaseUrl }) => {
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  const db = await openDatabase({ databaseUrl })
  const store = new Store(db, actor.userId)
  try {
    const chatId = await runProjectChat(store, actor, db)
    const taskChatId = await runScheduledTask(store, actor)
    const recent = await store.list(actor, { limit: 1 })
    const older = await store.list(actor, { limit: 1, cursor: recent.nextCursor! })
    assert.deepEqual(new Set([...recent.items, ...older.items].map(chat => chat.id)), new Set([chatId, taskChatId]))
  } finally {
    await store.close()
  }
})
