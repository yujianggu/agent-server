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

test.each(databases.filter(({ name }) => name !== 'external'))('$name preserves project IDs above the safe integer limit', async ({ databaseUrl }) => {
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  const store = new Store(await openDatabase({ databaseUrl }))
  const projects = [{ id: '9007199254740992', name: '项目甲' }, { id: '9007199254740993', name: '项目乙' }]
  try {
    await store.ensureLocalActor(actor, projects)
    assert.deepEqual(new Set((await store.projects(actor)).map(({ id }) => id)), new Set(projects.map(({ id }) => id)))
    for (const project of projects) {
      assert.equal((await store.projectManagement.detail(actor, project.id)).name, project.name)
      const result = await store.submit(actor, 'submit-' + project.id, { providerId: 'codex', text: '项目精度', projectId: project.id })
      assert.equal((await store.detail(actor, result.conversationId, 1)).conversation.projectId, project.id)
      const job = await store.claim('precision-worker', 30_000)
      assert.ok(job)
      assert.equal(job.projectId, project.id)
      await store.finish(job, 'completed')
    }
  } finally {
    await store.close()
  }
})

async function claimProjectTurn(store: Store, actor: Actor, db: Database) {
  const seed = { name: '测试项目' }
  await store.ensureLocalActor(actor, [seed])
  const [project] = await store.projects(actor)
  assert.ok(project)
  assert.equal(project.name, seed.name)
  await store.ensureLocalActor(actor, [seed])
  assert.deepEqual(await store.projects(actor), [project])
  await db.transaction(tx => tx.run('UPDATE users SET display_name = $2, username = $3 WHERE user_id = $1', [actor.userId, '张宁', 'zhang.ning']))
  const projectKeys = await db.transaction(tx => tx.rows(
    'SELECT id FROM projects WHERE (workspace_id, id) = ($1, $2)', [actor.workspaceId, project.id],
  ))
  assert.equal(String(projectKeys[0]?.id), project.id)
  assert.match(project.id, /^[1-9]\d*$/)

  const fileRefs = Array.from({ length: 2 }, () => ({ kind: 'attachment' as const, id: randomUUID() }))
  const input = { text: '测试 100%', providerId: 'codex' as const, projectId: project.id, modelId: 'test-model', fileRefs }
  const [initial, replay] = await Promise.all([store.submit(actor, 'chat', input), store.submit(actor, 'chat', input)])
  assert.deepEqual(initial, replay)
  const { conversationId: id, turnId } = initial
  assert.match(id, /^[1-9]\d*$/)
  const detail = await store.detail(actor, id, 10)
  assert.equal(detail.conversation.id, id)
  assert.equal(detail.activeTurn?.id, turnId)
  assert.equal(detail.messages[0]?.id, initial.messageId)
  assert.deepEqual(detail.messages[0]?.fileRefs, fileRefs)
  const [keys] = await db.transaction(tx => tx.rows(`
    SELECT c.id AS chat_key, t.id AS turn_key, m.id AS message_key
    FROM conversations c JOIN turns t ON t.conversation_id = c.id
    JOIN messages m ON m.message_id = t.user_message_id
    WHERE (c.id, t.turn_id, m.message_id) = (CAST($1 AS BIGINT), $2, $3)
  `, [id, turnId, initial.messageId]))
  assert.ok(keys)
  assert.equal(String(keys.chat_key), id)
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
  assert.equal(job.userDisplayName, '张宁')
  assert.equal(job.projectName, project.name)
  assert.equal(job.username, 'zhang.ning')
  assert.equal(job.userId, actor.userId)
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
  assert.equal(recovered.userDisplayName, job.userDisplayName)
  assert.equal(recovered.projectName, job.projectName)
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
  assert.match(task.conversationId, /^[1-9]\d*$/)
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

test.each(databases)('$name permanently deletes chat history and keeps the creation key spent', async ({ databaseUrl }) => {
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  const db = await openDatabase({ databaseUrl })
  const store = new Store(db, actor.userId)
  try {
    const chatId = await runProjectChat(store, actor, db)
    const taskChatId = await runScheduledTask(store, actor)
    await assert.rejects(store.deleteConversation(actor, taskChatId), { code: 'TASK_CONVERSATION', status: 409 })
    await assert.rejects(store.renameConversation(actor, taskChatId, '任务会话'), { code: 'TASK_CONVERSATION', status: 409 })

    const activeInput = { text: '删除后重试', providerId: 'codex' as const }
    const active = await store.submit(actor, 'delete-replay', activeInput)
    await assert.rejects(store.deleteConversation(actor, active.conversationId), { code: 'TURN_ACTIVE', status: 409 })
    const job = (await store.claim('delete-worker', 30_000))!
    assert.equal(job.turnId, active.turnId)
    await store.finish(job, 'completed')
    await store.deleteConversation(actor, active.conversationId)
    await assert.rejects(store.submit(actor, 'delete-replay', activeInput), { code: 'NOT_FOUND', status: 404 })

    await store.deleteConversation(actor, chatId)
    await db.transaction(async tx => {
      assert.deepEqual(await tx.rows('SELECT 1 FROM conversations WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)',
        [actor.workspaceId, chatId]), [])
      for (const table of ['messages', 'turns', 'conversation_events', 'conversation_user_states',
        'execution_jobs', 'message_files', 'provider_threads', 'provider_turn_refs', 'turn_library_inputs']) {
        assert.deepEqual(await tx.rows(`SELECT 1 FROM ${table} WHERE workspace_id = $1 AND conversation_id = CAST($2 AS BIGINT)`,
          [actor.workspaceId, chatId]), [], table)
      }
      assert.deepEqual(await tx.rows('SELECT 1 FROM idempotency_requests WHERE workspace_id = $1 AND scope_id = $2',
        [actor.workspaceId, chatId]), [])
    })
    assert.equal((await store.detail(actor, taskChatId, 1)).conversation.id, taskChatId)
  } finally {
    await store.close()
  }
})

test.each(databases.filter(({ name }) => name !== 'external'))('$name preserves full bigint conversation IDs through chat operations', async ({ databaseUrl }) => {
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  const db = await openDatabase({ databaseUrl })
  const store = new Store(db)
  const ids = ['9007199254740992', '9007199254740993']
  const legacyId = randomUUID()
  try {
    await store.ensureLocalActor(actor)
    const project = await store.personalProject(actor)
    await db.transaction(async tx => {
      for (const id of ids) {
        await tx.run(`INSERT INTO conversations (id, workspace_id, owner_id, project_id, title, provider_id, last_activity_at)
          VALUES (CAST($1 AS BIGINT), $2, $3, CAST($4 AS BIGINT), $1, 'codex', $5)`,
        [id, actor.workspaceId, actor.userId, project.id, new Date('2025-01-01T00:00:00.000Z')])
      }
      await tx.run(`INSERT INTO conversation_legacy_ids (workspace_id, legacy_conversation_id, conversation_id)
        VALUES ($1, $2, CAST($3 AS BIGINT))`, [actor.workspaceId, legacyId, ids[1]])
    })
    const recent = await store.list(actor, { limit: 1 })
    assert.equal(recent.items[0]?.id, ids[1])
    const older = await store.list(actor, { limit: 1, cursor: recent.nextCursor! })
    assert.equal(older.items[0]?.id, ids[0])
    assert.equal(await store.resolveConversationId(actor, legacyId), ids[1])
    const result = await store.submit(actor, 'precise-chat', { text: '会话精度' }, ids[1])
    assert.equal(result.conversationId, ids[1])
    assert.equal((await store.detail(actor, ids[0]!, 1)).messages.length, 0)
    const job = await store.claim('precision-worker', 30_000)
    assert.ok(job)
    assert.equal(job.conversationId, ids[1])
    assert.equal(job.legacyConversationId, legacyId)
    assert.equal((await store.events(actor, ids[1]!, 0)).at(-1)?.conversationId, ids[1])
  } finally {
    await store.close()
  }
})
