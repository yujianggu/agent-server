import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, test, vi } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { openStore, Store, StoreError } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/mock.js'
import { createRunner } from '../src/modules/turns/application/runner.js'

const actor = { userId: 'owner' }
const other = { userId: 'other' }
const project = { id: '10001', name: 'Agent Server' }
const newConversation = { text: '测试回合', providerId: 'codex' as const, projectId: project.id }

function matchesCode(code: string) {
  return (error: unknown) => error instanceof StoreError && error.code === code
}

test('creates one private default project per user and reuses it for first sends', async (t) => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor, [project])
  await store.ensureLocalActor(other)
  const personal = await store.personalProject(actor)
  assert.equal(personal.name, '个人聊天')
  assert.notEqual((await store.personalProject(other)).id, personal.id)
  assert.deepEqual(await store.projects(actor), [project])
  assert.deepEqual(await store.projectManagement.list(other), [])

  const input = { text: '个人会话', providerId: 'codex' as const }
  await assert.rejects(store.submit(other, 'foreign', { ...input, projectId: personal.id }), matchesCode('FORBIDDEN'))
  await assert.rejects(store.projectManagement.remove(actor, personal.id), matchesCode('FORBIDDEN'))

  const sameName = await store.projectManagement.create(actor, 'same-name', {
    name: personal.name, description: '业务项目', icon: 'folder',
  })
  const explicit = await store.submit(actor, 'explicit', { ...input, projectId: sameName.id })
  const submitted = await Promise.all(['first', 'second'].map(key => store.submit(actor, key, input)))
  const page = (await store.list(actor, { view: 'personal', limit: 10 })).items
  assert.deepEqual(new Set(page.map(({ id }) => id)), new Set(submitted.map(({ conversationId }) => conversationId)))
  assert.ok(page.every(({ projectId, projectName }) => projectId === personal.id && projectName === '个人聊天'))
  assert.deepEqual((await store.list(actor, { view: 'project', projectId: personal.id, limit: 10 })).items, [])
  assert.deepEqual((await store.list(actor, { view: 'project', projectId: sameName.id, limit: 10 })).items.map(({ id }) => id),
    [explicit.conversationId])
  const jobs = await Promise.all(submitted.concat(explicit).map(() => store.claim('worker', 10_000)))
  assert.equal(jobs.filter(job => job?.projectId === personal.id && job.projectKind === 'personal').length, 2)
  assert.equal(jobs.find(job => job?.projectId === sameName.id)?.projectKind, 'project')
  const defaults = await database.transaction(tx => tx.rows(
    'SELECT id FROM projects WHERE personal_owner_id = $1',
    [actor.userId],
  ))
  assert.deepEqual(defaults.map(({ id }) => String(id)), [personal.id])
})

test('claimed jobs carry the conversation owner and project across submission, continuation and removal', async t => {
  const store = await openStore()
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(other, [project])
  const chat = await store.submit(other, 'owner-chat', newConversation)
  const first = (await store.claim('worker', 10_000))!
  assert.equal(first.projectId, project.id)
  assert.equal(first.userId, other.userId)
  const personal = await store.personalProject(other)
  await assert.rejects(store.authorizeExecution({ ...first, projectId: personal.id }), matchesCode('FORBIDDEN'))
  await store.finish(first, 'completed')
  await store.submit(other, 'owner-next', { text: '继续' }, chat.conversationId)
  await store.projectManagement.remove(other, project.id)
  const queued = (await store.claim('worker', 10_000))!
  assert.equal(queued.projectId, project.id)
  await assert.rejects(store.authorizeExecution(queued), matchesCode('PROJECT_CHAT_READ_ONLY'))
  await store.submit(other, 'personal', { text: '个人聊天', providerId: 'codex' })
  assert.equal((await store.claim('worker', 10_000))!.projectId, personal.id)
})

test('isolates request keys per user while enforcing one provider binding for the platform', async t => {
  const store = await openStore()
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor)
  await store.ensureLocalActor(other)
  const input = { text: '新会话', providerId: 'codex' as const }
  const first = await store.submit(actor, 'same-request-key', input)
  const second = await store.submit(other, 'same-request-key', input)
  assert.notEqual(first.conversationId, second.conversationId)
  assert.deepEqual(await store.submit(actor, 'same-request-key', input), first)
  assert.deepEqual(await store.submit(other, 'same-request-key', input), second)

  const firstJob = await store.claim('first-worker', 10_000)
  const secondJob = await store.claim('second-worker', 10_000)
  assert.ok(firstJob && secondJob)
  assert.notEqual(firstJob.userId, secondJob.userId)
  await store.bindThread(firstJob, 'platform-thread')
  await assert.rejects(store.bindThread(secondJob, 'platform-thread'), matchesCode('PROVIDER_THREAD_CONFLICT'))
  await store.bindThread(secondJob, 'second-thread')
})

test('submissions are atomic and idempotent, even across concurrent requests', async (t) => {
  const store = await openStore({})
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor, [project])
  const [first, duplicate] = await Promise.all([
    store.submit(actor, 'initial', newConversation),
    store.submit(actor, 'initial', newConversation),
  ])
  assert.deepEqual(first, duplicate)
  await assert.rejects(store.submit(actor, 'initial', { ...newConversation, text: '另一个请求' }), matchesCode('IDEMPOTENCY_CONFLICT'))
  const page = await store.list(actor, { limit: 10 })
  assert.equal(page.items.length, 1)
  const detail = await store.detail(actor, first.conversationId, 20)
  assert.deepEqual(detail.messages.map(({ text }) => text), [newConversation.text])
  assert.equal(detail.activeTurn?.id, first.turnId)
  await assert.rejects(store.submit(actor, 'next', { text: '继续' }, first.conversationId), (error) =>
    matchesCode('TURN_ACTIVE')(error) && (error as StoreError).activeTurnId === first.turnId)
})

test('only the owner can access a project conversation and its views', async (t) => {
  const store = await openStore({})
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor, [project])
  await store.ensureLocalActor(other)
  const first = await store.submit(actor, 'first', newConversation)
  await assert.rejects(store.submit(other, 'foreign', newConversation), matchesCode('FORBIDDEN'))
  await assert.rejects(store.detail(other, first.conversationId, 20), matchesCode('NOT_FOUND'))
  await assert.rejects(store.events(other, first.conversationId, 0), matchesCode('NOT_FOUND'))
  await assert.rejects(store.viewState(other, first.conversationId, { pinned: true }), matchesCode('NOT_FOUND'))
  assert.deepEqual(await store.projects(other), [])
  assert.equal((await store.list(other, { limit: 10 })).items.length, 0)
})

test('recent, project, pin and title search consistently filter archived conversations', async (t) => {
  const store = await openStore({})
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor, [project])
  const first = await store.submit(actor, 'first', newConversation)
  const second = await store.submit(actor, 'second', { ...newConversation, text: 'another 100% keyword' })
  const pageOne = await store.list(actor, { view: 'project', projectId: project.id, limit: 1 })
  const pageTwo = await store.list(actor, { view: 'project', projectId: project.id, cursor: pageOne.nextCursor!, limit: 1 })
  assert.deepEqual(new Set([...pageOne.items, ...pageTwo.items].map(({ id }) => id)), new Set([first.conversationId, second.conversationId]))
  assert.deepEqual((await store.list(actor, { q: '%', limit: 10 })).items.map(({ id }) => id), [second.conversationId])
  await store.viewState(actor, first.conversationId, { pinned: true })
  await store.viewState(actor, first.conversationId, { archived: true })
  assert.equal((await store.list(actor, { view: 'pinned', limit: 10 })).items.length, 0)
  assert.equal((await store.list(actor, { q: '测试', limit: 10 })).items.length, 0)
  assert.equal((await store.detail(actor, first.conversationId, 20)).conversation.archived, true)
  const restored = await store.viewState(actor, first.conversationId, { archived: false })
  assert.equal(restored.pinned, true)
  assert.equal((await store.list(actor, { view: 'pinned', limit: 10 })).items[0]?.id, first.conversationId)
})

test('personal pages filter in storage and include conversations detached from a removed project', async (t) => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor, [project])
  await store.ensureLocalActor(other)
  const personalInput = { text: '个人会话', providerId: 'codex' as const }
  const earlier = await store.submit(actor, 'personal-earlier', personalInput)
  const latest = await store.submit(actor, 'personal-latest', personalInput)
  const archived = await store.submit(actor, 'personal-archived', personalInput)
  const foreign = await store.submit(other, 'personal-foreign', personalInput)
  const projectChats = await Promise.all(['project-first', 'project-second', 'project-third'].map(key =>
    store.submit(actor, key, newConversation)))
  await database.transaction(async tx => {
    const ordered = [earlier, latest, archived, foreign, ...projectChats]
    for (const [position, { conversationId }] of ordered.entries()) {
      await tx.rows('UPDATE conversations SET last_activity_at = $2 WHERE id = $1',
        [conversationId, new Date(Date.UTC(2025, 0, position + 1)).toISOString()])
    }
  })
  await store.viewState(actor, archived.conversationId, { archived: true })

  const first = await store.list(actor, { view: 'personal', limit: 1 })
  assert.deepEqual(first.items.map(({ id }) => id), [latest.conversationId])
  assert.ok(first.nextCursor)
  const second = await store.list(actor, { view: 'personal', limit: 1, cursor: first.nextCursor })
  assert.deepEqual(second.items.map(({ id }) => id), [earlier.conversationId])
  assert.equal(second.nextCursor, null)

  await store.projectManagement.remove(actor, project.id)
  const afterRemoval = await store.list(actor, { view: 'personal', limit: 10 })
  assert.deepEqual(afterRemoval.items.map(({ id }) => id),
    [...projectChats].reverse().concat(latest, earlier).map(({ conversationId }) => conversationId))
  const personal = await store.personalProject(actor)
  assert.ok(afterRemoval.items.every(({ projectId }) => projectId === personal.id))
})

test('retry preserves the input message and failed reply, and details use the persisted stream cursor', async (t) => {
  const store = await openStore({})
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor, [project])
  const first = await store.submit(actor, 'first', newConversation)
  const original = (await store.claim('worker', 10_000))!
  await store.bindThread(original, 'upstream-thread')
  await store.beginDispatch(original)
  await store.bindTurn(original, 'upstream-turn')
  await store.delta(original, 'partial')
  await store.finish(original, 'failed', 'UPSTREAM_UNAVAILABLE', 'unknown')
  const retry = await store.submit(actor, 'retry', { retryOfTurnId: first.turnId }, first.conversationId)
  assert.equal(retry.messageId, first.messageId)
  assert.notEqual(retry.turnId, first.turnId)
  const next = (await store.claim('worker', 10_000))!
  assert.equal(next.threadId, 'upstream-thread')
  await store.beginDispatch(next)
  await store.delta(next, 'o')
  const interim = await store.detail(actor, first.conversationId, 20)
  await store.delta(next, 'k')
  await store.replace(next, 'okay')
  await store.finish(next, 'completed', undefined, 'known')
  await store.finish(next, 'failed', 'late')
  await store.delta(next, 'late')
  const events = await store.events(actor, first.conversationId, interim.cursor)
  assert.deepEqual(events.map(({ type }) => type), ['message.delta', 'message.updated', 'turn.finished'])
  assert.deepEqual(events.map(({ seq }) => seq), [interim.cursor + 1, interim.cursor + 2, interim.cursor + 3])
  const latest = await store.detail(actor, first.conversationId, 1)
  assert.deepEqual(latest.messages.map(({ text }) => text), ['okay'])
  assert.equal(latest.activeTurn, null)
  assert.deepEqual((await store.messages(actor, first.conversationId, latest.nextCursor!, 20)).items.map(({ text }) => text), [newConversation.text, 'partial'])
})

test('stop closes queued jobs and reports a durable stopping request for active jobs', async (t) => {
  const store = await openStore({})
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor, [project])
  const queued = await store.submit(actor, 'queued', newConversation)
  assert.equal((await store.stop(actor, queued.conversationId, queued.turnId)).status, 'stopped')
  assert.equal(await store.claim('worker', 10_000), null)
  const active = await store.submit(actor, 'active', { text: '下一轮' }, queued.conversationId)
  const job = (await store.claim('worker', 10_000))!
  await assert.rejects(store.beginDispatch(job), matchesCode('PROVIDER_THREAD_UNBOUND'))
  await store.bindThread(job, 'stored-thread')
  await store.beginDispatch(job)
  assert.equal((await store.stop(actor, active.conversationId, active.turnId)).status, 'stopping')
  assert.equal(await store.renew(job, 10_000), 'stopping')
  await store.finish(job, 'stopped', undefined, 'known')
  assert.equal((await store.stop(actor, active.conversationId, active.turnId)).status, 'stopped')
})

test('promotes a legacy mock binding once and retains its messages and provider turn reference', async t => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor, [project])
  const first = await store.submit(actor, 'mock-first', newConversation)
  const mock = (await store.claim('mock', 10_000))!
  const mockThread = 'mock-thread-' + mock.turnId
  const mockTurn = 'mock-turn-' + mock.turnId
  await store.bindThread(mock, mockThread)
  await store.beginDispatch(mock)
  await store.bindTurn(mock, mockTurn)
  await store.delta(mock, 'saved mock reply')
  await store.finish(mock, 'completed')

  await store.submit(actor, 'native-next', { text: 'new prompt' }, first.conversationId)
  const next = (await store.claim('native', 10_000))!
  assert.equal(next.threadId, mockThread)
  await assert.rejects(store.bindThread(mock, 'native-thread'), matchesCode('LEASE_LOST'))
  await assert.rejects(store.bindThread(next, 'mock-thread-' + next.turnId), matchesCode('PROVIDER_THREAD_CONFLICT'))
  await store.bindThread(next, 'native-thread')
  await store.bindThread(next, 'native-thread')
  await assert.rejects(store.bindThread(next, 'other-native-thread'), matchesCode('PROVIDER_THREAD_CONFLICT'))
  await store.beginDispatch(next)
  await store.bindTurn(next, 'native-turn')
  await store.delta(next, 'saved native reply')
  await store.finish(next, 'completed')

  const detail = await store.detail(actor, first.conversationId, 20)
  assert.deepEqual(detail.messages.map(({ text }) => text), [newConversation.text, 'saved mock reply', 'new prompt', 'saved native reply'])
  const refs = await database.transaction(tx => tx.rows<{ provider_turn_id: string }>(
    'SELECT provider_turn_id FROM provider_turn_refs WHERE conversation_id = $1 ORDER BY provider_turn_id',
    [first.conversationId],
  ))
  assert.deepEqual(refs.map(({ provider_turn_id }) => provider_turn_id), [mockTurn, 'native-turn'])
  await store.submit(actor, 'native-again', { text: 'follow-up' }, first.conversationId)
  assert.equal((await store.claim('native', 10_000))?.threadId, 'native-thread')
})

test('restart reclaims an expired undispatched job, then fences an expired dispatched job', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-storage-'))
  let store = await openStore({ dataDir })
  try {
    await store.ensureLocalActor(actor, [project])
    const first = await store.submit(actor, 'first', newConversation)
    const previous = (await store.claim('disconnected', 50))!
    await store.bindThread(previous, 'persistent-thread')
    await delay(70)
    await store.close()
    store = await openStore({ dataDir })
    await store.recover()
    const retry = (await store.claim('next', 500))!
    assert.equal(retry.turnId, first.turnId)
    assert.ok(retry.leaseVersion > previous.leaseVersion)
    assert.equal(retry.threadId, 'persistent-thread')
    assert.equal(retry.projectId, project.id)
    assert.equal(retry.recovery, undefined)
    await store.beginDispatch(retry)
    await store.bindTurn(retry, 'persistent-turn')
    await store.delta(retry, 'saved')
    await store.delta(previous, 'late')
    await delay(520)
    await store.recover()
    const recovery = (await store.claim('reconcile', 10_000))!
    assert.equal(recovery.projectId, project.id)
    assert.deepEqual(recovery.recovery, { providerTurnId: 'persistent-turn' })
    assert.ok(recovery.leaseVersion > retry.leaseVersion)
    assert.equal(await store.claim('other', 1000), null)
    await assert.rejects(store.beginDispatch(recovery), matchesCode('LEASE_LOST'))
    await store.delta(retry, 'late')
    await store.finish(retry, 'completed')
    await store.finish(recovery, 'failed', 'PROVIDER_OUTCOME_UNKNOWN', 'unknown')
    const detail = await store.detail(actor, first.conversationId, 20)
    assert.deepEqual(detail.messages.map(({ text }) => text), [newConversation.text, 'saved'])
    assert.equal(detail.turns.at(-1)?.status, 'failed')
    assert.equal(detail.turns.at(-1)?.outcome, 'unknown')
    assert.equal((await store.events(actor, first.conversationId, 0)).filter(({ type }) => type === 'turn.started').length, 1)
  } finally {
    await store.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('publishes the accepted user message and preserves ordered file references across retry', async (t) => {
  const store = await openStore()
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor)
  const fileRefs = [
    { kind: 'library' as const, id: 'eb68b205-f7e1-44b1-b886-ac42565bdcab' },
    { kind: 'attachment' as const, id: 'ed035d16-9e2c-4334-9d9b-4d21eafd1732' },
  ]
  const draft = { text: 'read these', providerId: 'codex' as const, fileRefs }
  let validations = 0
  const first = await store.submit(actor, 'first', draft, undefined, async () => { validations += 1 })
  await assert.doesNotReject(store.submit(actor, 'first', draft, undefined, async () => {
    throw new Error('resource was revoked')
  }))
  assert.equal(validations, 1)
  const events = await store.events(actor, first.conversationId, 0)
  assert.equal(events[0]?.type, 'message.updated')
  if (events[0]?.type === 'message.updated') assert.deepEqual(events[0].data.message.fileRefs, fileRefs)
  assert.equal(events[1]?.type, 'turn.queued')
  const job = (await store.claim('first-attempt', 10_000))!
  assert.deepEqual(job.fileRefs, fileRefs)
  await store.finish(job, 'failed')
  const attempt = await store.submit(actor, 'retry', { retryOfTurnId: first.turnId }, first.conversationId)
  const retried = (await store.claim('second-attempt', 10_000))!
  assert.equal(retried.userMessageId, attempt.messageId)
  assert.deepEqual(retried.fileRefs, fileRefs)
  assert.equal((await store.events(actor, first.conversationId, 0)).filter(({ type }) => type === 'message.updated').length, 1)
  assert.equal((await store.events(actor, first.conversationId, 0)).filter(({ type }) => type === 'turn.queued').length, 2)
})

test('removed project chats remain readable and cannot dispatch or continue in a personal directory', async (t) => {
  const store = await openStore()
  const runner = createRunner(store, new MockProvider({ delayMs: 0 }), 10, () => {})
  t.onTestFinished(async () => {
    await runner.close()
    await store.close()
  })
  await store.ensureLocalActor(actor, [project])
  const submitted = await store.submit(actor, 'first', newConversation)
  const job = await store.claim('worker', 10_000)
  assert.ok(job)
  await store.projectManagement.remove(actor, project.id)
  Object.defineProperty(store, 'claim', { value: vi.fn(store.claim).mockResolvedValueOnce(job) })
  runner.start()
  await expect.poll(async () => (await store.detail(actor, submitted.conversationId, 20)).activeTurn).toBeNull()
  const detail = await store.detail(actor, submitted.conversationId, 20)
  assert.equal(detail.conversation.projectId, (await store.personalProject(actor)).id)
  assert.equal(detail.turns[0]?.status, 'failed')
  await assert.rejects(store.submit(actor, 'continue', { text: 'continue' }, submitted.conversationId), matchesCode('PROJECT_CHAT_READ_ONLY'))
  await assert.rejects(store.submit(actor, 'retry', { retryOfTurnId: submitted.turnId }, submitted.conversationId), matchesCode('PROJECT_CHAT_READ_ONLY'))
})

test('a disabled account cannot dispatch or replay an existing claimed turn', async (t) => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor, [project])
  await store.ensureLocalActor(other)
  const first = await store.submit(actor, 'first', newConversation)
  const job = (await store.claim('worker', 10_000))!
  await store.bindThread(job, 'bound-thread')
  await database.transaction(tx => tx.run('UPDATE users SET active = false WHERE user_id = $1', [actor.userId]))
  await assert.rejects(store.authorizeExecution(job), matchesCode('FORBIDDEN'))
  await assert.rejects(store.beginDispatch(job), matchesCode('FORBIDDEN'))
  await assert.rejects(store.submit(actor, 'continue', { text: '继续' }, first.conversationId), matchesCode('NOT_FOUND'))
  await assert.rejects(store.events(actor, first.conversationId, 0), matchesCode('NOT_FOUND'))
  assert.equal((await store.list(actor, { limit: 10 })).items.length, 0)
})

test('resource validation failure rolls back submissions and lets the same request succeed later', async (t) => {
  const store = await openStore()
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor, [project])
  await assert.rejects(store.submit(actor, 'waiting', newConversation, undefined, async () => {
    throw new StoreError('ATTACHMENT_NOT_READY', 409)
  }), matchesCode('ATTACHMENT_NOT_READY'))
  assert.deepEqual((await store.list(actor, { limit: 10 })).items, [])
  assert.equal(await store.claim('worker', 1_000), null)
  const accepted = await store.submit(actor, 'waiting', newConversation)
  assert.equal((await store.detail(actor, accepted.conversationId, 20)).activeTurn?.status, 'queued')
})

test('replay rejects cursors behind the retained event watermark and accepts the watermark itself', async (t) => {
  const database = await openDatabase({})
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  await store.ensureLocalActor(actor, [project])
  const first = await store.submit(actor, 'first', newConversation)
  await database.transaction(async (tx) => {
    await tx.rows('DELETE FROM conversation_events WHERE conversation_id = $1 AND seq <= 1', [first.conversationId])
    await tx.rows('UPDATE conversations SET events_pruned_through_seq = 1 WHERE id = $1', [first.conversationId])
  })
  await assert.rejects(store.events(actor, first.conversationId, 0), matchesCode('CURSOR_EXPIRED'))
  await assert.rejects(store.events(actor, first.conversationId, 3), matchesCode('INVALID_CURSOR'))
  assert.deepEqual((await store.events(actor, first.conversationId, 1)).map(({ seq }) => seq), [2])
})
