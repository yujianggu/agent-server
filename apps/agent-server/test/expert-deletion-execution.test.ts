import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import type { ConversationDetail, Expert, Submission } from '@agent-server/protocol'
import { test } from 'vitest'
import { openStore } from '../src/adapters/persistence/index.js'
import { createAgentServer } from '../src/server.js'

const actor = { workspaceId: 'expert-deletion', userId: 'member' }

async function waitForTurn(read: () => Promise<Response>) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const response = await read()
    assert.equal(response.status, 200)
    const body = await response.json() as { data: ConversationDetail }
    if (!body.data.activeTurn) return body.data
    await delay(20)
  }
  throw new Error('Expert deletion test turn did not finish')
}

test('deleting a used expert preserves chat history, revokes a staged turn, and permits another expert', async t => {
  const store = await openStore()
  let arrived!: () => void
  let proceed!: () => void
  const staged = new Promise<void>(resolve => { arrived = resolve })
  const continueDispatch = new Promise<void>(resolve => { proceed = resolve })
  let attempts = 0
  let dispatched = 0
  const app = createAgentServer({
    store, identity: () => actor, pollMs: 20,
    provider: {
      async run(input) {
        attempts++
        await input.bindThread(input.threadId ?? 'expert-removal-chat')
        if (attempts === 2) {
          arrived()
          await continueDispatch
        }
        await input.beforeDispatch()
        dispatched++
        await input.replace('完整回复')
      },
    },
  })
  t.onTestFinished(async () => {
    proceed()
    await app.close()
  })
  await store.ensureLocalActor(actor)
  const origin = await app.start(0)
  const root = origin + '/api/v1'
  const submit = (path: string, body: unknown, key: string) => fetch(root + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  })

  const creation = await submit('/experts', {
    name: '交付专家', code: 'delivery-expert', instruction: '核对交付项目。',
  }, 'create-removable-expert')
  assert.equal(creation.status, 201)
  const { data: expert } = await creation.json() as { data: Expert }
  const first = await submit('/conversations', {
    text: '核对第一份交付记录', providerId: 'codex', defaultExpertId: expert.id,
  }, 'first-using-expert')
  assert.equal(first.status, 201)
  const { data: conversation } = await first.json() as { data: Submission }
  const path = '/conversations/' + conversation.conversationId
  const read = () => fetch(root + path)
  const before = await waitForTurn(read)
  assert.equal(before.turns.at(-1)?.status, 'completed')

  assert.equal((await submit(path + '/turns', { text: '核对第二份交付记录' }, 'staged-using-expert')).status, 202)
  try {
    await Promise.race([staged, delay(4000, undefined, { ref: false }).then(() => {
      throw new Error('Execution did not reach beforeDispatch')
    })])
    const deletion = await fetch(root + '/experts/' + expert.id, { method: 'DELETE' })
    assert.equal(deletion.status, 200)
    const deleted = await deletion.json() as { data: { id: string } }
    assert.deepEqual(deleted.data, { id: expert.id })
  } finally {
    proceed()
  }

  const after = await waitForTurn(read)
  assert.equal(dispatched, 1)
  assert.equal(after.turns.at(-1)?.errorCode, 'EXPERT_UNAVAILABLE')
  assert.deepEqual(after.turns[0], before.turns[0])
  assert.equal(after.messages.some(({ text }) => text === '完整回复'), true)
  assert.equal((await fetch(root + '/experts/' + expert.id)).status, 404)
  assert.equal((await submit(path + '/turns', { text: '沿用已删除的默认专家' }, 'missing-default')).status, 422)

  const createdReplacement = await submit('/experts', {
    name: '接任专家', code: 'replacement-expert', instruction: '继续核对交付记录。',
  }, 'create-replacement-expert')
  assert.equal(createdReplacement.status, 201)
  const { data: replacement } = await createdReplacement.json() as { data: Expert }
  const options = await fetch(root + '/home/options')
  assert.equal(options.status, 200)
  const { data } = await options.json() as { data: { experts: { id: string }[] } }
  assert.ok(!data.experts.some(({ id }) => id === expert.id))
  assert.ok(data.experts.some(({ id }) => id === replacement.id))
  assert.equal((await submit(path + '/turns', { text: '请新专家继续', expertOverrideId: replacement.id }, 'use-replacement')).status, 202)
  const finished = await waitForTurn(read)
  assert.equal(finished.turns.at(-1)?.status, 'completed')
  assert.equal(finished.turns.at(-1)?.expert?.id, replacement.id)
})
