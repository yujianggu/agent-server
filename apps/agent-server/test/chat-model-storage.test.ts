import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store, StoreError } from '../src/adapters/persistence/index.js'

const actor = { workspaceId: 'workspace', userId: 'owner' }

test('accepted model changes update the conversation default and snapshot each attempted turn', async (t) => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor)

  const first = await store.submit(actor, 'first', { text: '计划任务', providerId: 'codex', modelId: 'gpt-5.2' })
  const id = first.conversationId
  const original = (await store.claim('worker', 10_000))!
  assert.equal(original.modelId, 'gpt-5.2')
  await assert.rejects(store.submit(actor, 'blocked', { text: '切换模型', modelId: 'gpt-5.2-codex' }, id),
    (error) => error instanceof StoreError && error.code === 'TURN_ACTIVE')
  assert.equal((await store.detail(actor, id, 10)).conversation.modelId, 'gpt-5.2')
  await store.finish(original, 'completed')

  const switchInput = { text: '切换模型', modelId: 'gpt-5.2-codex' }
  await assert.rejects(store.submit(actor, 'rejected', switchInput, id, async () => {
    throw new Error('validation failed')
  }), /validation failed/)
  assert.equal((await store.detail(actor, id, 10)).conversation.modelId, 'gpt-5.2')

  const switched = await store.submit(actor, 'switch', switchInput, id)
  const second = (await store.claim('worker', 10_000))!
  assert.equal(second.modelId, switchInput.modelId)
  await store.finish(second, 'completed')
  const inherited = await store.submit(actor, 'continue', { text: '沿用上次模型' }, id)
  const third = (await store.claim('worker', 10_000))!
  assert.equal(third.modelId, switchInput.modelId)
  await store.finish(third, 'failed', 'PROVIDER_TURN_FAILED')

  await database.transaction(async tx => {
    await tx.rows('UPDATE conversations SET model_id = $2 WHERE conversation_id = $1', [id, 'gpt-5.1'])
  })
  assert.deepEqual(await store.submit(actor, 'switch', switchInput, id), switched)
  const retried = await store.submit(actor, 'retry', { retryOfTurnId: inherited.turnId }, id)
  const retry = (await store.claim('worker', 10_000))!
  assert.equal(retry.turnId, retried.turnId)
  assert.equal(retry.modelId, switchInput.modelId)

  const detail = await store.detail(actor, id, 10)
  assert.equal(detail.conversation.modelId, 'gpt-5.1')
  assert.deepEqual(detail.turns.map(turn => turn.modelId), ['gpt-5.2', switchInput.modelId, switchInput.modelId, switchInput.modelId])
  const events = await store.events(actor, id, 0)
  const modelChanged = events.find(event => event.type === 'turn.queued' && event.turnId === switched.turnId)
  assert.ok(modelChanged?.type === 'turn.queued')
  assert.equal(modelChanged.data.conversationModelId, switchInput.modelId)
  const queued = events.find(event => event.type === 'turn.queued' && event.turnId === retried.turnId)
  assert.ok(queued?.type === 'turn.queued')
  assert.equal(queued.data.turn.modelId, switchInput.modelId)
  assert.equal(queued.data.conversationModelId, undefined)
})

test('reopening keeps previously stored chats and retries without a model selection', async (t) => {
  const path = await mkdtemp(join(tmpdir(), 'agent-model-reopen-'))
  const dataDir = join(path, 'db')
  let currentStore: Store | undefined
  t.onTestFinished(async () => {
    try { await currentStore?.close() } finally {
      await rm(path, { recursive: true, force: true })
    }
  })

  const previous = await openDatabase({ dataDir })
  const oldStore = currentStore = new Store(previous)
  await oldStore.ensureLocalActor(actor)
  const legacy = await oldStore.submit(actor, 'legacy', { text: '原有聊天', providerId: 'codex' })
  const job = (await oldStore.claim('worker', 10_000))!
  await oldStore.finish(job, 'failed', 'PROVIDER_TURN_FAILED')
  await oldStore.close()
  currentStore = undefined

  const reopened = await openDatabase({ dataDir })
  const store = currentStore = new Store(reopened)
  const detail = await store.detail(actor, legacy.conversationId, 10)
  assert.equal(detail.conversation.modelId, undefined)
  assert.equal(detail.turns[0]?.modelId, undefined)
  await reopened.transaction(async tx => {
    await tx.rows('UPDATE conversations SET model_id = $2 WHERE conversation_id = $1', [legacy.conversationId, 'gpt-5.2'])
  })
  const retried = await store.submit(actor, 'retry-legacy', { retryOfTurnId: legacy.turnId }, legacy.conversationId)
  const retry = (await store.claim('worker', 10_000))!
  assert.equal(retry.turnId, retried.turnId)
  assert.equal(retry.modelId, undefined)
})
