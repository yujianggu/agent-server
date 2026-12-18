import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isBuiltin } from 'node:module'
import { expect, test, vi, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { markSkillChange } from '../src/modules/managed-skills/resource-changes.js'
import { SkillChangeResolver } from '../src/modules/managed-skills/skill-change-resolver.js'
import { codexSkillLocation } from '../src/adapters/providers/codex/skill-location.js'
import type { CodexConnection } from '../src/adapters/providers/codex/connection.js'
import { prepareProjectSkills } from '../src/adapters/providers/codex/project-skills.js'
import { createRunner } from '../src/modules/turns/application/runner.js'

const actor = { userId: 'owner' }
const project = { ...actor, projectKind: 'project' as const, projectId: '10001' }
const pin = { skillCode: 'notes', source: 'mine', skillId: '101', version: 1, sourceCommit: 'a'.repeat(40) }
const dbOptions = isBuiltin('node:sqlite') ? { databaseUrl: 'sqlite::memory:' } : {}

async function fixture(t: TestContext) {
  const db = await openDatabase(dbOptions)
  const store = new Store(db)
  await store.ensureLocalActor(actor, [{ id: project.projectId, name: 'A' }])
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'project-skills-')))
  const root = join(cwd, 'checkout')
  t.onTestFinished(async () => { await db.close(); await rm(cwd, { recursive: true, force: true }) })
  const location = codexSkillLocation(cwd)
  const link = join(location.directory, 'notes')
  const marker = join(location.directory, '.change-token')
  const release = vi.fn()
  const source = {
    pin: vi.fn(async () => ({ generation: '1', release })),
    acquire: vi.fn(async () => ({ generation: '1', targets: new Map([['notes', root]]), release })),
  }
  await mkdir(root)
  const entry = join(root, 'SKILL.md')
  await writeFile(entry, '---\nname: notes\ndescription: Test\n---\nBody')
  const effectiveChatSkills = vi.fn(async () => [pin])
  const resolver = new SkillChangeResolver(db, { effectiveChatSkills }, { root, source })
  const change = async () => db.transaction(async tx => {
    await markSkillChange(tx, actor.userId)
    const [row] = await tx.rows<{change_token:string}>('SELECT change_token FROM user_resource_changes')
    return row!.change_token
  })
  const request = vi.fn(async () => {
    const present = await realpath(link).catch(() => null)
    return { data: [{ cwd, errors: [], skills: present
      ? [{ path: entry, name: 'notes', description: 'Test', enabled: true, scope: 'repo' }] : [] }] }
  })
  const state = { request, skillRevision: 0 }
  const connection = state as unknown as CodexConnection
  const run = (token: string | null, signal = new AbortController().signal) =>
    prepareProjectSkills(connection, cwd, location, resolver.forTurn(project, token)!, signal)
  return { connection, location, cwd, state, db, store, source, effectiveChatSkills, change, run, request, root, marker, link, release, resolver }
}

test('reuses same-project skill discovery, pins active turns and removes the last skill only after release', async t => {
  const f = await fixture(t)
  const token = await f.change()
  const a = await f.run(token)
  expect(await realpath(f.link)).toBe(f.root)
  expect(await readFile(f.marker, 'utf8')).toBe(token)
  const b = await f.run(token)
  expect(f.effectiveChatSkills).toHaveBeenCalledTimes(1)
  expect(f.request).toHaveBeenCalledTimes(1)
  expect(a.loaded.get('notes')).toBe(join(f.root, 'SKILL.md'))
  f.effectiveChatSkills.mockResolvedValue([])
  const next = await f.change()
  const pending = f.run(next)
  a.release()
  await new Promise(resolve => setTimeout(resolve, 30))
  expect(await realpath(f.link)).toBe(f.root)
  b.release()
  const c = await pending
  c.release()
  expect(c.loaded.size).toBe(0)
  expect(f.request).toHaveBeenCalledTimes(2)
  expect(await readFile(f.marker, 'utf8')).toBe(next)
  expect(f.release).toHaveBeenCalledTimes(2)
})

test('failed discovery rolls back the install, releases the checkout, and never acknowledges', async t => {
  const f = await fixture(t)
  const token = await f.change()
  f.request.mockRejectedValue(new Error('bad upstream'))
  await expect(f.run(token)).rejects.toThrow()
  await expect(realpath(f.link)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(f.marker)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(f.release).toHaveBeenCalled()
})

test('cancelled installation waits do not change the active target or strand later requests', async t => {
  const f = await fixture(t)
  const active = await f.run(await f.change())
  const token = await f.change()
  const controller = new AbortController()
  const waiting = f.run(token, controller.signal)
  controller.abort()
  await expect(waiting).rejects.toThrow()
  active.release()
  const next = await f.run(token)
  next.release()
  expect(await readFile(f.marker, 'utf8')).toBe(token)
})

test('the first installation between claim and dispatch fences even a previously null token', async t => {
  const f = await fixture(t)
  await f.store.submit(actor, 'skill-guard', { text: 'test', providerId: 'codex', projectId: project.projectId })
  const job = (await f.store.claim('worker', 30_000))!
  await f.store.bindThread(job, 'thread-guard')
  const token = await f.change()
  await expect(f.store.beginDispatch(job, [], [], null)).rejects.toMatchObject({ code: 'SKILL_SELECTION_CHANGED' })
  await f.store.beginDispatch(job, [], [], token)
})

test('runner refreshes stale selections before dispatch without creating a second thread', async t => {
  const f = await fixture(t)
  const run = vi.fn(async (input: import('../src/modules/turns/ports/turn-provider.js').ProviderInput) => {
    await input.bindThread('same-thread')
    if (!input.threadId) await f.change()
    await input.beforeDispatch(input.projectSkills!.claimedToken)
    await input.bindTurn('turn')
    await input.replace('ok')
  })
  await f.store.submit(actor, 'retry', { text: 'test', providerId: 'codex', projectId: project.projectId })
  const worker = createRunner(f.store, { run, supportsProjectSkills: true }, 10, vi.fn(), undefined, undefined, false, undefined, f.resolver)
  worker.start()
  try {
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    expect(run.mock.calls[1]![0].threadId).toBe('same-thread')
    expect(run.mock.calls[1]![0].projectSkills!.claimedToken).toBeTruthy()
  } finally { await worker.close() }
})

test('a skills/changed notification overlapping a reload causes one fresh verification', async t => {
  const f = await fixture(t)
  const token = await f.change()
  const original = f.request.getMockImplementation()!
  f.request.mockImplementationOnce(async () => {
    f.state.skillRevision++
    return original()
  })
  const a = await f.run(token)
  a.release()
  expect(f.request).toHaveBeenCalledTimes(2)
  f.source.pin.mockRejectedValueOnce(Object.assign(new Error('Removed snapshot'), { code: 'ENOENT' }))
  const b = await f.run(token)
  b.release()
  expect(f.source.acquire).toHaveBeenCalledTimes(2)
})

test('isolates failed discoveries, acknowledges partial progress and lets a later explicit retry recover', async t => {
  const f = await fixture(t)
  const token = await f.change()
  const original = f.request.getMockImplementation()!
  const notify = vi.fn(async () => {})
  const run = (text = 'hello') => prepareProjectSkills(f.connection, f.cwd, f.location, f.resolver.forTurn(project, token)!,
    new AbortController().signal, { userText: text, skillNotice: notify })
  const failureFile = join(f.location.directory, '.agent-server-skill-errors.json')
  f.request.mockImplementation(async () => ({ data: [{ cwd: f.cwd, errors: [], skills: [] }] }))
  const a = await run()
  a.release()
  expect(a.loaded.size).toBe(0)
  await expect(realpath(f.link)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(f.marker, 'utf8')).toBe(token)
  expect(JSON.parse(await readFile(failureFile, 'utf8'))).toMatchObject([{ skillCode: 'notes', retryCount: 1 }])
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ state: 'unavailable', notify: true }))
  const b = await run()
  b.release()
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ state: 'unavailable', notify: false, retryCount: 2 }))
  const calls = f.request.mock.calls.length
  const c = await run()
  c.release()
  expect(f.request).toHaveBeenCalledTimes(calls)
  await expect(run('use $notes')).rejects.toMatchObject({ code: 'SKILL_EXPLICIT_UNAVAILABLE' })
  const d = await run('another plain question')
  d.release()
  f.request.mockImplementation(original)
  const recovered = await run('use $notes')
  recovered.release()
  expect(recovered.loaded.has('notes')).toBe(true)
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ state: 'recovered', notify: true }))
  await expect(readFile(failureFile)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('a healthy immutable target survives another source failure and is not reacquired on a local retry', async t => {
  const f = await fixture(t)
  const token = await f.change()
  const other = { ...pin, skillCode: 'other', skillId: '102' }
  f.effectiveChatSkills.mockResolvedValue([pin, other])
  const acquireAvailable = vi.fn(async (_scope, pins: typeof pin[]) => ({
    generation: '1', release: f.release, failures: new Map([['other', 'SKILL_SOURCE_INVALID']]),
    targets: new Map(pins.filter(p => p.skillCode === 'notes').map(p => [p.skillCode, f.root])),
  }))
  Object.assign(f.source, { acquireAvailable })
  const run = () => prepareProjectSkills(f.connection, f.cwd, f.location, f.resolver.forTurn(project, token)!,
    new AbortController().signal)
  const first = await run()
  expect(first.loaded.has('notes')).toBe(true)
  expect(f.release).toHaveBeenCalledTimes(1)
  first.release()
  const second = await run()
  second.release()
  expect(acquireAvailable.mock.calls[1]![1]).toEqual([other])
  expect(second.loaded.has('notes')).toBe(true)
  f.effectiveChatSkills.mockResolvedValue([pin])
  const last = await f.run(await f.change())
  last.release()
  await expect(readFile(join(f.location.directory, '.agent-server-skill-errors.json'))).rejects.toMatchObject({ code: 'ENOENT' })
})

test('retrying an unavailable item cannot bless a replaced file from the healthy set', async t => {
  const f = await fixture(t)
  const token = await f.change()
  const other = { ...pin, skillCode: 'other', skillId: '102' }
  f.effectiveChatSkills.mockResolvedValue([pin, other])
  const acquireAvailable = vi.fn(async (_scope, pins: typeof pin[]) => ({
    generation: '1', release: f.release, failures: new Map([['other', 'SKILL_SOURCE_INVALID']]),
    targets: new Map(pins.filter(p => p.skillCode === 'notes').map(p => [p.skillCode, f.root])),
  }))
  Object.assign(f.source, { acquireAvailable })
  const first = await f.run(token)
  first.release()
  await writeFile(join(f.root, 'SKILL.md'), 'replacement')
  acquireAvailable.mockResolvedValueOnce({ generation: '2', release: f.release, targets: new Map(),
    failures: new Map([['notes', 'SKILL_SOURCE_INVALID'], ['other', 'SKILL_SOURCE_INVALID']]) })
  const second = await f.run(token)
  second.release()
  expect(acquireAvailable.mock.calls[1]![1]).toEqual([pin, other])
  expect(second.loaded.size).toBe(0)
})

test('rechecks a hot project when discovery was invalidated while checking the marker', async t => {
  const f = await fixture(t)
  const token = await f.change()
  Object.assign(f.source, { acquireAvailable: f.source.acquire })
  const first = await f.run(token)
  first.release()
  const context = f.resolver.forTurn(project, token)!
  const check = context.check
  context.check = vi.fn(check).mockImplementationOnce(async () => { f.state.skillRevision++; return false })
  const next = await prepareProjectSkills(f.connection, f.cwd, f.location, context, new AbortController().signal)
  next.release()
  expect(f.request).toHaveBeenCalledTimes(2)
})

test('a declared name inconsistent with its verified installation is never used as an alias', async t => {
  const f = await fixture(t)
  const token = await f.change()
  const original = f.request.getMockImplementation()!
  f.request.mockImplementation(async () => {
    const result = await original()
    for (const skill of result.data[0]!.skills) skill.name = 'unrelated'
    return result
  })
  await expect(f.run(token)).rejects.toMatchObject({ code: 'SKILL_PREPARATION_FAILED' })
  await expect(readFile(f.marker)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('checks an explicitly mentioned file before taking the hot path', async t => {
  const f = await fixture(t)
  const token = await f.change()
  const run = () => prepareProjectSkills(f.connection, f.cwd, f.location, f.resolver.forTurn(project, token)!,
    new AbortController().signal, { userText: 'use $notes' })
  const first = await run()
  first.release()
  await writeFile(join(f.root, 'SKILL.md'), 'replacement')
  f.source.acquire.mockRejectedValueOnce(new Error('Unverified source'))
  await expect(run()).rejects.toMatchObject({ code: 'SKILL_PREPARATION_FAILED' })
  expect(f.source.acquire).toHaveBeenCalledTimes(2)
})

test('an oversized list only degrades after removing links and receiving a clean confirmation', async t => {
  const f = await fixture(t)
  const token = await f.change()
  const original = f.request.getMockImplementation()!
  const { RpcFailure } = await import('../src/adapters/providers/codex/connection.js')
  f.request.mockImplementation(async () => {
    const result = await original()
    if (result.data[0]!.skills.length) throw new RpcFailure('oversized')
    return result
  })
  const isolated = await f.run(token)
  isolated.release()
  expect(isolated.loaded.size).toBe(0)
  expect(f.request).toHaveBeenCalledTimes(3)
  await expect(realpath(f.link)).rejects.toMatchObject({ code: 'ENOENT' })
  f.request.mockRejectedValue(new RpcFailure('oversized'))
  await expect(f.run(token)).rejects.toMatchObject({ code: 'SKILL_PREPARATION_FAILED' })
})

test('system leases span the turn and refresh independently of project installation state', async t => {
  const f = await fixture(t)
  f.effectiveChatSkills.mockResolvedValue([])
  const release = vi.fn()
  const target = new Map([['notes', f.root]])
  const system = { acquire: vi.fn(async () => ({ targets: target, token: 'shared-1', release })) }
  const context = { ...f.resolver.forTurn(project, null)!, system }
  const run = () => prepareProjectSkills(f.connection, f.cwd, f.location, context, AbortSignal.timeout(4000))
  const path = join(f.root, 'SKILL.md')
  f.request.mockResolvedValue({ data: [{ cwd: f.cwd, errors: [], skills: [
    { name: 'notes', description: 'Shared', path, scope: 'user', enabled: true },
  ] }] })
  const first = await run()
  expect(first.systemToken).toBe('shared-1')
  expect(first.token).toBeNull()
  expect(first.loaded.get('notes')).toBe(path)
  expect(release).not.toHaveBeenCalled()
  first.release()
  first.release()
  expect(release).toHaveBeenCalledTimes(1)
  const again = await run()
  again.release()
  expect(f.request).toHaveBeenCalledTimes(1)
  system.acquire.mockResolvedValue({ targets: target, token: 'reinstalled', release })
  const reinstalled = await run()
  reinstalled.release()
  expect(reinstalled.systemToken).toBe('reinstalled')
  expect(f.request).toHaveBeenCalledTimes(2)
  system.acquire.mockResolvedValue({ targets: new Map(), token: 'shared-2', release })
  await expect(run()).rejects.toMatchObject({ code: 'SKILL_PREPARATION_FAILED' })
  expect(release).toHaveBeenCalledTimes(4)
  f.request.mockResolvedValue({ data: [{ cwd: f.cwd, errors: [], skills: [] }] })
  const removed = await run()
  removed.release()
  expect(removed.systemToken).toBe('shared-2')
  expect(removed.loaded.size).toBe(0)
  expect(release).toHaveBeenCalledTimes(5)
  await expect(realpath(f.link)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(f.marker)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('Codex namesakes remain installed in both scopes without injecting a preferred path', async t => {
  const f = await fixture(t)
  const token = await f.change()
  const shared = join(f.root, 'shared')
  await mkdir(shared)
  const path = join(shared, 'SKILL.md')
  await writeFile(path, '---\nname: notes\ndescription: Shared\n---\nBody')
  const acquire = async () => ({ targets: new Map([['notes', shared]]), token: 'system', release() {} })
  const context = { ...f.resolver.forTurn(project, token)!, system: { acquire } }
  const original = f.request.getMockImplementation()!
  f.request.mockImplementation(async () => {
    const result = await original()
    result.data[0]!.skills.push({ name: 'notes', description: 'Shared', path, scope: 'user', enabled: true })
    return result
  })
  const turn = await prepareProjectSkills(f.connection, f.cwd, f.location, context, AbortSignal.timeout(4000), { userText: '$notes' })
  turn.release()
  expect(turn.loaded.has('notes')).toBe(false)
  expect(await realpath(f.link)).toBe(f.root)
  expect(await readFile(f.marker, 'utf8')).toBe(token)
})
