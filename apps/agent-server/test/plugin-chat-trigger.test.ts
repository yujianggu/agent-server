import { isBuiltin } from 'node:module'
import { expect, test, vi, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/mock.js'
import { currentResourceToken, markResourceChange, markSystemResourceChange } from '../src/modules/managed-skills/resource-changes.js'
import { createRunner } from '../src/modules/turns/application/runner.js'

const owner = { userId: 'owner' }
const project = { id: '109', name: 'Team' }
const message = { text: 'hello', providerId: 'codex' as const }

async function fixture(t: TestContext, url?: string) {
  const db = await openDatabase({ databaseUrl: url })
  const store = new Store(db)
  const provider = new MockProvider({ delayMs: 0 })
  const run = vi.spyOn(provider, 'run')
  const inspect = vi.fn().mockResolvedValue(undefined)
  const report = vi.fn()
  const runner = createRunner(store, provider, 10, report, undefined, undefined, false, undefined, undefined, { inspect })
  t.onTestFinished(async () => { await runner.close(); await store.close() })
  await store.ensureLocalActor(owner, [project])
  const tokens = await db.transaction(async tx => {
    await markResourceChange(tx, owner.userId, 'skill')
    await markResourceChange(tx, owner.userId, 'plugin')
    await markSystemResourceChange(tx, 'plugin')
    return { user: await currentResourceToken(tx, owner.userId, 'plugin'), system: await currentResourceToken(tx, '_system', 'plugin') }
  })
  return { db, store, tokens, run, inspect, report, runner }
}

for (const url of isBuiltin('node:sqlite') ? [undefined, 'sqlite::memory:'] : [undefined]) {
  test('only new authorized turns schedule plugin checks outside the provider, even on retry ' + (url ?? 'postgres'), async t => {
    const { store, tokens, run, inspect, report, runner } = await fixture(t, url)
    const first = await store.submit(owner, 'first', message)
    const claimed = (await store.claim('initial', 10000))!
    expect(claimed).toMatchObject({ pluginChangeToken: tokens.user, systemPluginChangeToken: tokens.system })
    expect(claimed.skillChangeToken).not.toBe(tokens.user)
    await store.finish(claimed, 'failed')
    await store.submit(owner, 'retry', { retryOfTurnId: first.turnId }, first.conversationId)
    const wait = (id: string) => expect.poll(async () => (await store.detail(owner, id, 10)).turns.at(-1)?.status).toBe('completed')
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    inspect.mockReturnValueOnce(pending).mockRejectedValueOnce(new Error('private checkout information'))
    runner.start()
    try {
      await wait(first.conversationId)
      expect(inspect).toHaveBeenCalledWith({ ...owner, projectId: claimed.projectId, projectKind: 'personal' }, tokens, expect.any(AbortSignal))
    } finally { release() }
    const next = await store.submit(owner, 'next', { text: 'again' }, first.conversationId)
    await wait(next.conversationId)
    expect(report).toHaveBeenCalledWith('turn.plugin_change_check_failed', { turnId: next.turnId })
    const team = await store.submit(owner, 'team', { ...message, projectId: project.id })
    await wait(team.conversationId)
    expect(inspect).toHaveBeenCalledTimes(3)
    expect(inspect).toHaveBeenLastCalledWith({ ...owner, projectId: project.id, projectKind: 'project' }, tokens, expect.any(AbortSignal))
    const output = JSON.stringify([run.mock.calls, report.mock.calls])
    for (const value of [tokens.system!, tokens.user!, 'private checkout information']) expect(output).not.toContain(value)
  })
}

test('already dispatched recovery and denied project turns never schedule plugin checks', async t => {
  const { store, runner, inspect } = await fixture(t)
  const first = await store.submit(owner, 'first', message)
  const job = (await store.claim('worker', 10000))!
  await store.bindThread(job, 'thread')
  await store.beginDispatch(job)
  const other = await store.submit(owner, 'team', { ...message, projectId: project.id })
  const denied = (await store.claim('worker', 10000))!
  await store.projectManagement.remove(owner, project.id)
  Object.defineProperty(store, 'claim', { value: vi.fn(store.claim)
    .mockResolvedValueOnce({ ...job, threadId: 'thread', recovery: { providerTurnId: 'abc' } })
    .mockResolvedValueOnce(denied) })
  runner.start()
  for (const { conversationId } of [first, other]) {
    await expect.poll(async () => (await store.detail(owner, conversationId, 10)).activeTurn).toBeNull()
  }
  expect(inspect).not.toHaveBeenCalled()
})

for (const url of isBuiltin('node:sqlite') ? [undefined, 'sqlite::memory:'] : [undefined]) {
  test('late plugin checks only publish safe transitions in the triggering chat ' + (url ?? 'postgres'), async t => {
    const { store, inspect, runner, tokens } = await fixture(t, url)
    let reject!: (error: Error) => void
    inspect.mockReturnValueOnce(new Promise<void>((_, fail) => { reject = fail }))
      .mockRejectedValueOnce(new Error('still broken'))
    const { conversationId, turnId } = await store.submit(owner, 'late', message)
    const idle = (id: string) => expect.poll(async () => (await store.detail(owner, id, 10)).turns.at(-1)?.status).toBe('completed')
    const notices = async () => (await store.events(owner, conversationId, 0)).filter(e => e.type === 'turn.plugin_notice')
    runner.start()
    await idle(conversationId)
    reject(new Error('private checkout information'))
    await expect.poll(notices).toMatchObject([{ turnId, data: { state: 'unavailable' } }])
    const retry = await store.submit(owner, 'again', { text: 'again' }, conversationId)
    await idle(conversationId)
    const other = await store.submit(owner, 'other', message)
    await idle(other.conversationId)
    expect((await store.detail(owner, other.conversationId, 10)).turns[0]?.pluginNotice).toBeUndefined()
    const last = await store.submit(owner, 'fixed', { text: 'fixed' }, conversationId)
    await idle(conversationId)
    await expect.poll(notices).toMatchObject([{ turnId }, { turnId: last.turnId, data: { state: 'recovered' } }])
    const history = (await store.detail(owner, conversationId, 10)).turns
    expect(history.map(turn => turn.pluginNotice)).toEqual([{ state: 'unavailable' }, undefined, { state: 'recovered' }])
    const earlier = await store.messages(owner, conversationId, '5', 4)
    expect(earlier.turns.find(turn => turn.id === turnId)?.pluginNotice).toEqual({ state: 'unavailable' })
    expect(earlier.turns.find(turn => turn.id === retry.turnId)?.pluginNotice).toBeUndefined()
    const output = JSON.stringify([history, await notices()])
    for (const value of [tokens.system!, tokens.user!, 'private checkout information']) expect(output).not.toContain(value)
  })
}

test('plugin notices reject obsolete checks and keep failures without an assistant reply', async t => {
  const { store, db } = await fixture(t)
  const { conversationId } = await store.submit(owner, 'first', message)
  const first = (await store.claim('first', 10000))!
  await store.finish(first, 'failed')
  await store.submit(owner, 'second', { text: 'again' }, conversationId)
  const job = (await store.claim('worker', 10000))!
  await store.pluginNotice(first, 'unavailable')
  await store.pluginNotice({ ...job, leaseVersion: job.leaseVersion + 1 }, 'unavailable')
  await store.pluginNotice(job, 'recovered')
  expect((await store.events(owner, conversationId, 0)).some(e => e.type === 'turn.plugin_notice')).toBe(false)
  await store.pluginNotice(job, 'unavailable')
  await store.finish(job, 'failed')
  const page = await store.messages(owner, conversationId, '3', 2)
  expect(page.turns).toMatchObject([{ id: job.turnId, pluginNotice: { state: 'unavailable' } }])
  await store.submit(owner, 'third', { text: 'again' }, conversationId)
  const next = (await store.claim('worker', 10000))!
  await db.transaction(tx => markResourceChange(tx, owner.userId, 'plugin'))
  await store.pluginNotice(next, 'recovered')
  expect((await store.events(owner, conversationId, 0)).filter(e => e.type === 'turn.plugin_notice')).toHaveLength(1)
})

test('machine-only refresh failures stay private and notice write failures never fail a reply', async t => {
  const { db, store, inspect, report, runner } = await fixture(t)
  await db.transaction(tx => tx.run("DELETE FROM user_resource_changes WHERE resource_type = 'plugin'"))
  const writeNotice = vi.fn().mockRejectedValue(new Error('private write failure'))
  Object.defineProperty(store, 'pluginNotice', { value: writeNotice })
  inspect.mockRejectedValue(new Error('private checkout failure'))
  const first = await store.submit(owner, 'initial', message)
  runner.start()
  const idle = () => expect.poll(async () => (await store.detail(owner, first.conversationId, 10)).turns.at(-1)?.status)
    .toBe('completed')
  await idle()
  expect(inspect).toHaveBeenCalledOnce()
  expect(writeNotice).not.toHaveBeenCalled()
  await db.transaction(tx => markSystemResourceChange(tx, 'plugin'))
  const next = await store.submit(owner, 'next', { text: 'next' }, first.conversationId)
  await idle()
  expect(writeNotice).toHaveBeenCalledOnce()
  expect(report).toHaveBeenCalledWith('turn.plugin_notice_failed', { turnId: next.turnId })
  expect(JSON.stringify(report.mock.calls)).not.toContain('private')
})

test('a late plugin result after project removal never enters the retained conversation', async t => {
  const { store } = await fixture(t)
  const { conversationId } = await store.submit(owner, 'project', { ...message, projectId: project.id })
  const job = (await store.claim('worker', 10000))!
  await store.finish(job, 'completed')
  await store.projectManagement.remove(owner, project.id)
  await store.pluginNotice(job, 'unavailable')
  const events = await store.events(owner, conversationId, 0)
  expect(events.some(event => event.type === 'turn.plugin_notice')).toBe(false)
})
