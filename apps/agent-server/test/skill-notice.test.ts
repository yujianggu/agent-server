import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { expect, test, vi } from 'vitest'
import { conversationDetailSchema, conversationMessagesPageSchema } from '@agent-server/protocol'
import { openStore } from '../src/adapters/persistence/index.js'
import { createRunner } from '../src/modules/turns/application/runner.js'
import { ProviderFailure } from '../src/modules/turns/ports/turn-provider.js'

const actor = { userId: 'reader' }
const unavailable = { skillCode: 'report', version: 2, state: 'unavailable', reason: 'format' } as const
const recovered = { skillCode: 'report', version: 2, state: 'recovered' } as const
const notice = { ...unavailable, errorCode: 'SKILL_SOURCE_INVALID', retryCount: 2, notify: true }
const engines = [undefined, ...(isBuiltin('node:sqlite') ? ['sqlite::memory:'] : [])]

test.for(engines)('only public skill transitions reach the event stream and conversation history (%s)', async (databaseUrl, t) => {
  const store = await openStore({ databaseUrl })
  const report = vi.fn()
  const runner = createRunner(store, { async run(input) {
    await input.bindThread('thread')
    await input.skillNotice?.(notice)
    await input.skillNotice?.(notice)
    await input.skillNotice?.({ ...notice, notify: false, retryCount: 3 })
    await input.skillNotice?.({ ...notice, state: 'native', version: 0, skillCode: 'native', errorCode: '/private/key' })
    await input.skillNotice?.({ ...notice, ...recovered })
    await input.beforeDispatch()
    await input.bindTurn('upstream')
    await input.delta('ok')
  } }, 10, report)
  t.onTestFinished(async () => { await runner.close(); await store.close() })
  await store.ensureLocalActor(actor)
  const { conversationId, turnId } = await store.submit(actor, randomUUID(), { providerId: 'codex', text: 'private message' })
  runner.start()
  await vi.waitFor(async () => {
    expect((await store.detail(actor, conversationId, 2)).activeTurn).toBeNull()
  })
  const detail = conversationDetailSchema.parse(await store.detail(actor, conversationId, 2))
  expect(detail.turns[0]).toMatchObject({ status: 'completed', skillNotices: [unavailable, recovered] })
  const events = await store.events(actor, conversationId, 0)
  const notices = events.filter(e => e.type === 'turn.skill_notice')
  expect(notices.map(e => e.data)).toEqual([{ notices: [unavailable, recovered] }])
  expect((await store.events(actor, conversationId, notices[0]!.seq)).filter(e => e.type === 'turn.skill_notice')).toHaveLength(0)
  const page = conversationMessagesPageSchema.parse(await store.messages(actor, conversationId, '3', 2))
  expect(page.turns[0]?.skillNotices).toEqual([unavailable, recovered])
  expect(report).toHaveBeenCalledWith('turn.skill_notice', expect.objectContaining({
    conversationId, turnId, userId: actor.userId, projectId: detail.conversation.projectId, ...unavailable,
    code: notice.errorCode, retryCount: 2,
  }))
  expect(report).toHaveBeenCalledWith('turn.skill_notice', expect.objectContaining({ state: 'native' }))
  expect(JSON.stringify(report.mock.calls)).not.toMatch(/private|message/)
})

test('explicit failure retains its notice without an assistant reply and rejects stale jobs', async t => {
  const store = await openStore({})
  const runner = createRunner(store, { async run(input) {
    await input.skillNotice?.(notice)
    throw new ProviderFailure('SKILL_EXPLICIT_UNAVAILABLE')
  } }, 10, () => {})
  t.onTestFinished(async () => { await runner.close(); await store.close() })
  await store.ensureLocalActor(actor)
  const { conversationId } = await store.submit(actor, randomUUID(), { providerId: 'codex', text: '$report' })
  const job = await store.claim('stale', 10_000)
  await expect(store.skillNotices({ ...job!, leaseVersion: 0 }, [unavailable])).rejects.toMatchObject({ code: 'LEASE_LOST' })
  await store.finish(job!, 'stopped')
  await store.submit(actor, randomUUID(), { text: '$report' }, conversationId)
  runner.start()
  await vi.waitFor(async () => {
    expect((await store.detail(actor, conversationId, 2)).activeTurn).toBeNull()
  })
  const history = await store.messages(actor, conversationId, '3', 1)
  expect(history.turns.at(-1)).toMatchObject({ errorCode: 'SKILL_EXPLICIT_UNAVAILABLE', skillNotices: [unavailable] })
})

test('a large failing batch is visible before dispatch and survives a later thread failure', async t => {
  const store = await openStore({})
  const codes = ['SKILL_SOURCE_UNAVAILABLE', 'SKILL_INSTALL_FAILED', 'SKILL_NOT_FOUND', 'SKILL_INVALID', 'SKILL_NAME_CONFLICT']
  const reasons = ['source', 'install', 'discovery', 'format', 'conflict']
  let resume!: () => void
  const start = new Promise<void>(resolve => { resume = resolve })
  const runner = createRunner(store, { async run(input) {
    for (let i = 0; i < 500; i++) {
      await input.skillNotice?.({ ...notice, skillCode: 'report-' + i, errorCode: codes[i % codes.length]! })
    }
    await start
    throw new ProviderFailure('PROVIDER_UNAVAILABLE')
  } }, 10, () => {})
  t.onTestFinished(async () => { resume(); await runner.close(); await store.close() })
  await store.ensureLocalActor(actor)
  const { conversationId } = await store.submit(actor, randomUUID(), { providerId: 'codex', text: 'hello' })
  runner.start()
  await vi.waitFor(async () => {
    const detail = await store.detail(actor, conversationId, 2)
    expect(detail.activeTurn?.skillNotices).toHaveLength(500)
    expect(detail.activeTurn?.skillNotices?.slice(0, 5).map(item => item.reason)).toEqual(reasons)
  })
  resume()
  await vi.waitFor(async () => {
    const detail = await store.detail(actor, conversationId, 2)
    expect(detail.turns[0]?.errorCode).toBe('PROVIDER_UNAVAILABLE')
    expect(detail.turns[0]?.skillNotices).toHaveLength(500)
  })
  expect((await store.events(actor, conversationId, 0)).filter(e => e.type === 'turn.skill_notice')).toHaveLength(1)
})

test('a failed notice write leaves the answer usable and private diagnostics out of logs', async t => {
  const store = await openStore({})
  const report = vi.fn()
  const write = vi.fn<typeof store.skillNotices>().mockRejectedValue(new Error('/private/key'))
  Object.defineProperty(store, 'skillNotices', { value: write })
  const runner = createRunner(store, { async run(input) {
    await input.skillNotice?.({ ...notice, skillCode: '/private/path', errorCode: '/private/key' })
    await input.skillNotice?.(notice)
    await input.bindThread('thread')
    await input.beforeDispatch()
    await input.bindTurn('turn')
    await input.delta('ok')
  } }, 10, report)
  t.onTestFinished(async () => { await runner.close(); await store.close() })
  await store.ensureLocalActor(actor)
  const { conversationId, turnId } = await store.submit(actor, randomUUID(), { providerId: 'codex', text: 'hello' })
  runner.start()
  await vi.waitFor(async () => {
    expect((await store.detail(actor, conversationId, 2)).turns[0]?.status).toBe('completed')
  })
  expect(write).toHaveBeenCalledWith(expect.objectContaining({ turnId }), [unavailable])
  expect(report).toHaveBeenCalledWith('turn.skill_notice_failed', expect.objectContaining({ turnId }))
  expect(JSON.stringify(report.mock.calls)).not.toContain('/private')
})
