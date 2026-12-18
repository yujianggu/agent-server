import { randomBytes, randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { expect, test, vi, type TestContext } from 'vitest'
import { openDatabase, type Database, type Transaction } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { ManagedSkillRepository, type ManagedPackageRepository } from '../src/modules/managed-skills/repository.js'
import { ServiceError } from '../src/service-error.js'
import { insertOfficialMarketSources } from './official-market-fixture.js'

const author = { userId: 'release-author' }
const other = { userId: 'other-author' }
const code = 'release-test'
const spec = { id: code, name: 'Release test', summary: 'A package for testing publication' }
const marketCommit = 'a'.repeat(40)
const request = (version = 1) => ({ requestId: randomUUID(), version, categoryId: 'office' })
const engines = [undefined, ...(isBuiltin('node:sqlite') ? ['sqlite::memory:'] : [])]
const memory = engines.at(-1)

async function installVersion(repo: ManagedPackageRepository, version: number, actor = author) {
  await repo.createVersion(actor, code, {
    commit: String(version).repeat(40), packageVersion: version + '.0.0', packageDigest: String(version).repeat(64),
  })
  await repo.install(actor, code, { source: 'mine', version })
}

async function fixture(t: TestContext, databaseUrl: string | undefined, kind: 'skill' | 'plugin' = 'skill') {
  vi.stubEnv('AGENT_MARKET_TOKEN_KEY', randomBytes(32).toString('base64url'))
  const db = await openDatabase({ databaseUrl })
  const store = new Store(db)
  t.onTestFinished(async () => { vi.unstubAllEnvs(); await store.close() })
  await insertOfficialMarketSources(db)
  for (const actor of [author, other]) await store.ensureLocalActor(actor)
  const repo = kind === 'skill' ? new ManagedSkillRepository(db) : new ManagedPluginRepository(db)
  const { workId } = await repo.create(author, spec)
  await installVersion(repo, 1)
  return { db, store, repo, workId }
}

// The reader and publisher share one transactional connection on each embedded engine.
// A transaction held across the mirror would block renew until this timeout rejects.
async function duringMirror<T>(work: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Publication is holding the database during Git I/O')), 2_000)
    })])
  } finally { clearTimeout(timer) }
}

test.for(engines)('Git publication releases SQL for unrelated chat leases and hides unfinished work (%s)', async (url, t) => {
  const { repo, store, workId } = await fixture(t, url)
  await store.submit(other, 'heartbeat', { text: 'test', providerId: 'codex' })
  const job = (await store.claim('chat-worker', 20_000))!
  const input = request()
  const result = await repo.publish(author, code, input, async (owned, version, beforePush, requestId) => {
    expect(await duringMirror(store.renew(job, 20_000))).toBe('running')
    expect(owned.workId).toBe(workId)
    expect(version.version).toBe(1)
    expect(requestId).toBe(input.requestId)
    expect(await repo.publicationOperation(author, code, workId)).toMatchObject({ status: 'running', requestId })
    expect(await repo.publication(author, code)).toBeNull()
    await beforePush()
    expect(await duringMirror(store.renew(job, 20_000))).toBe('running')
    return marketCommit
  }, workId)
  expect(result).toMatchObject({ version: 1, status: 'published', commit: marketCommit })
  expect(await repo.publicationOperation(author, code, workId)).toMatchObject({ status: 'completed' })
  expect(await repo.market(other, code)).toMatchObject({ publication: result })
})

async function due(db: Database, id: string) {
  await db.transaction(tx => tx.run(
    'UPDATE market_publication_operations SET next_attempt_at=$1 WHERE request_id=$2', [new Date(0), id]))
}

async function snapshot(db: Database, requestId: string) {
  const [row] = await db.transaction(tx => tx.rows(
    'SELECT * FROM market_publication_operations WHERE request_id=$1', [requestId]))
  return row
}

test.for(['skill', 'plugin'] as const)('coalesces concurrent %s requests, fences the shared market path and replays the result', async (kind, t) => {
  const { repo, db, workId } = await fixture(t, memory, kind)
  const input = request()
  const rival = await repo.create(other, spec)
  await installVersion(repo, 1, other)
  const submissions = await Promise.all([
    repo.enqueuePublication(author, code, input, workId),
    repo.enqueuePublication(author, code, input, workId),
    repo.enqueuePublication(author, code, request(), workId),
  ])
  for (const job of submissions) expect(job).toEqual(submissions[0])
  expect(submissions[0]).toMatchObject({ ...input, status: 'pending', attemptCount: 0 })
  expect(await db.transaction(tx => tx.rows('SELECT id FROM market_publication_operations'))).toHaveLength(1)
  const different = { ...input, categoryId: 'review' }
  await expect(repo.enqueuePublication(author, code, different, workId)).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
  await expect(repo.enqueuePublication(author, code, { ...different, requestId: randomUUID() }, workId))
    .rejects.toMatchObject({ code: 'PUBLICATION_IN_PROGRESS' })
  await expect(repo.enqueuePublication(other, code, request(), rival.workId)).rejects.toMatchObject({ code: 'PUBLICATION_IN_PROGRESS' })
  await expect(repo.cancelPublication(other, code, input.requestId, workId)).rejects.toMatchObject({ status: 409 })
  let writes = 0
  await repo.recoverPublications(async (owned, version, beforePush, id) => {
    expect(owned.workId).toBe(workId)
    expect(version.commit).toBe('1'.repeat(40))
    expect(id).toBe(input.requestId)
    await beforePush()
    writes++
    return marketCommit
  })
  const replay = vi.fn(async () => marketCommit)
  await repo.recoverPublications(replay)
  const published = await repo.publish(author, code, input, replay, workId)
  expect(published).toMatchObject({ status: 'published', commit: marketCommit })
  if (kind === 'plugin') expect(published).toMatchObject({ packageVersion: '1.0.0', packageDigest: '1'.repeat(64) })
  expect(writes).toBe(1)
  expect(replay).not.toHaveBeenCalled()
  expect(await snapshot(db, input.requestId)).toMatchObject({ status: 'completed', market_commit: marketCommit,
    lease_token: null, lease_until: null, active_key: null })
  await repo.unlist(author, code, workId)
  expect(await repo.publish(author, code, input, replay, workId)).toMatchObject({ status: 'unlisted' })
  expect(replay).not.toHaveBeenCalled()
})

test('a transient failure preserves the old listing and retries only after its deadline', async t => {
  const { repo, db } = await fixture(t, memory)
  const previous = await repo.publish(author, code, { ...request(), commit: marketCommit })
  await installVersion(repo, 2)
  const input = request(2)
  await repo.enqueuePublication(author, code, input)
  await repo.recoverPublications(async () => { throw new ServiceError('SKILL_GIT_UNAVAILABLE', 503) })
  expect(await repo.publication(author, code)).toEqual(previous)
  const job = await repo.publicationOperation(author, code)
  expect(job).toMatchObject({ status: 'pending', lastError: 'SKILL_GIT_UNAVAILABLE', attemptCount: 1 })
  expect(job?.nextAttemptAt).toBeTruthy()
  await db.transaction(tx => tx.run('UPDATE market_publication_operations SET next_attempt_at=$1 WHERE request_id=$2',
    [new Date(Date.now() + 60_000), input.requestId]))
  const git = vi.fn(async () => 'b'.repeat(40))
  await repo.recoverPublications(git)
  expect(git).not.toHaveBeenCalled()
  await due(db, input.requestId)
  await new ManagedSkillRepository(db).recoverPublications(git)
  expect(git).toHaveBeenCalledOnce()
  expect(await repo.publication(author, code)).toMatchObject({ status: 'published', version: 2, commit: 'b'.repeat(40) })
  expect(await repo.publicationOperation(author, code)).toMatchObject({ status: 'completed', lastError: null })
})

test('permanent credential failure releases the active slot and cannot publish later', async t => {
  const { repo, db } = await fixture(t, memory)
  const input = request()
  await repo.enqueuePublication(author, code, input)
  await repo.recoverPublications(async () => { throw new ServiceError('MARKET_GIT_CREDENTIAL_REQUIRED', 409) })
  expect(await snapshot(db, input.requestId)).toMatchObject({ status: 'failed', active_key: null,
    lease_token: null, last_error: 'MARKET_GIT_CREDENTIAL_REQUIRED' })
  await due(db, input.requestId)
  const git = vi.fn(async () => marketCommit)
  await repo.recoverPublications(git)
  expect(git).not.toHaveBeenCalled()
  expect(await repo.publication(author, code)).toBeNull()
  const next = await repo.enqueuePublication(author, code, request())
  expect(next.status).toBe('pending')
  expect(await repo.cancelPublication(author, code, next.requestId)).toMatchObject({ status: 'cancelled' })
  await repo.recoverPublications(git)
  expect(git).not.toHaveBeenCalled()
})

test('unlisting while a mirror is running prevents late completion from relisting the card', async t => {
  const { repo, db } = await fixture(t, memory)
  await repo.publish(author, code, { ...request(), commit: marketCommit })
  await installVersion(repo, 2)
  const input = request(2)
  await repo.enqueuePublication(author, code, input)
  let attempted = false
  await repo.recoverPublications(async (_owned, _version, beforePush) => {
    await beforePush()
    await duringMirror(repo.unlist(author, code))
    attempted = true
    return 'b'.repeat(40)
  })
  expect(attempted).toBe(true)
  expect(await repo.publication(author, code)).toMatchObject({ status: 'unlisted', version: 1 })
  expect(['superseded', 'cancelled']).toContain((await snapshot(db, input.requestId))?.status)
  const git = vi.fn(async () => marketCommit)
  await repo.recoverPublications(git)
  expect(git).not.toHaveBeenCalled()
})

test('a cancellation before the push is detected by the original writer, even after a new request', async t => {
  const { repo } = await fixture(t, memory)
  const first = request()
  const next = request()
  await repo.enqueuePublication(author, code, first)
  let cancelled = false
  let pushed = false
  await repo.recoverPublications(async (_owned, _version, beforePush) => {
    await repo.cancelPublication(author, code, first.requestId)
    await repo.enqueuePublication(author, code, next)
    cancelled = true
    await beforePush()
    pushed = true
    return marketCommit
  })
  expect(cancelled).toBe(true)
  expect(pushed).toBe(false)
  expect(await repo.publicationOperation(author, code)).toMatchObject({ status: 'pending', requestId: next.requestId })
  expect(await repo.publication(author, code)).toBeNull()
})

test('a different worker reclaims only expired leases and fences late results', async t => {
  const { db, repo } = await fixture(t, memory)
  const next = new ManagedSkillRepository(db)
  const input = request()
  await repo.enqueuePublication(author, code, input)
  const winner = vi.fn(async () => 'b'.repeat(40))
  let expired = false
  await repo.recoverPublications(async (_owned, _version, beforePush) => {
    await beforePush()
    await next.recoverPublications(winner)
    if (winner.mock.calls.length > 0) throw new Error('running lease was stolen')
    await db.transaction(tx => tx.run(`UPDATE market_publication_operations
      SET lease_until=$1,next_attempt_at=$1 WHERE request_id=$2`, [new Date(0), input.requestId]))
    expired = true
    await next.recoverPublications(winner)
    return 'c'.repeat(40)
  })
  expect(expired).toBe(true)
  expect(winner).toHaveBeenCalledOnce()
  expect(await repo.publication(author, code)).toMatchObject({ commit: 'b'.repeat(40), status: 'published' })
  expect(await snapshot(db, input.requestId)).toMatchObject({ status: 'completed', active_key: null, lease_token: null })
})

test('a recorded Git commit survives a failed visibility transaction and is verified on restart', async t => {
  const { repo, db } = await fixture(t, memory)
  const input = request()
  await repo.enqueuePublication(author, code, input)
  let interrupted = false
  const failing: Database = {
    close: () => db.close(),
    transaction: action => db.transaction(tx => {
      const guarded: Transaction = { ...tx, async run(sql, values) {
        if (!interrupted && /INSERT INTO managed_package_releases/i.test(sql)) {
          interrupted = true
          throw new Error('simulated lost SQL connection')
        }
        return tx.run(sql, values)
      } }
      return action(guarded)
    }),
  }
  await new ManagedSkillRepository(failing).recoverPublications(async () => marketCommit)
  expect(interrupted).toBe(true)
  expect(await snapshot(db, input.requestId)).toMatchObject({ status: 'git_completed', market_commit: marketCommit })
  expect(await repo.publication(author, code)).toBeNull()
  await due(db, input.requestId)
  const observed: Array<string | undefined> = []
  await new ManagedSkillRepository(db).recoverPublications(async (_owned, _version, _beforePush, _id, recorded) => {
    observed.push(recorded)
    return marketCommit
  })
  expect(observed).toEqual([marketCommit])
  expect(await repo.publication(author, code)).toMatchObject({ status: 'published', commit: marketCommit })
  expect(await db.transaction(tx => tx.rows("SELECT request_id FROM managed_package_releases WHERE package_kind='skill'")))
    .toEqual([{ request_id: input.requestId }])
})

test('revoked publication eligibility after Git succeeds cannot expose a new card', async t => {
  const { db, repo } = await fixture(t, memory)
  const input = request()
  await repo.enqueuePublication(author, code, input)
  let disabled = false
  await repo.recoverPublications(async (_owned, _version, beforePush) => {
    await beforePush()
    await db.transaction(tx => tx.run("UPDATE market_categories SET enabled=FALSE WHERE category_id='office'"))
    disabled = true
    return marketCommit
  })
  expect(disabled).toBe(true)
  expect(await repo.publication(author, code)).toBeNull()
  expect(await db.transaction(tx => tx.rows("SELECT id FROM market_items WHERE kind='skill'"))).toEqual([])
})

test('an earlier version loses eligibility before its worker can push', async t => {
  const { db, repo } = await fixture(t, memory)
  const first = request()
  await repo.enqueuePublication(author, code, first)
  let upgraded = false
  let pushed = false
  await repo.recoverPublications(async (_owned, _version, beforePush) => {
    await installVersion(repo, 2)
    upgraded = true
    await beforePush()
    pushed = true
    return marketCommit
  })
  expect(upgraded).toBe(true)
  expect(pushed).toBe(false)
  expect(await repo.publication(author, code)).toBeNull()
  const failed = await snapshot(db, first.requestId)
  expect(failed?.active_key).toBeNull()
  expect(['superseded', 'failed']).toContain(failed?.status)
  expect(await repo.enqueuePublication(author, code, request(2))).toMatchObject({ version: 2, status: 'pending' })
})

test('same code and request ID in the two package kinds claim independent paths and workers', async t => {
  const { db, repo } = await fixture(t, memory)
  const plugin = new ManagedPluginRepository(db)
  await plugin.create(author, spec)
  await installVersion(plugin, 1)
  const input = request()
  await Promise.all([repo.enqueuePublication(author, code, input), plugin.enqueuePublication(author, code, input)])
  const rows = await db.transaction(tx => tx.rows('SELECT active_key,target_path FROM market_publication_operations'))
  expect(new Set(rows.map(row => row.active_key)).size).toBe(2)
  expect(new Set(rows.map(row => row.target_path))).toEqual(new Set(['skills/' + code, 'plugins/' + code]))
  await plugin.recoverPublications(async () => marketCommit)
  expect(await plugin.publication(author, code)).toMatchObject({ status: 'published' })
  expect(await repo.publication(author, code)).toBeNull()
  expect(await repo.publicationOperation(author, code)).toMatchObject({ status: 'pending' })
})

test('archiving an unlisted work cancels its pending relist, even after restore', async t => {
  const { repo, db, workId } = await fixture(t, memory)
  await repo.publish(author, code, { ...request(), commit: marketCommit })
  await repo.unlist(author, code, workId)
  const input = request()
  await repo.enqueuePublication(author, code, input, workId)
  await repo.archive(author, code, workId!)
  expect(await snapshot(db, input.requestId)).toMatchObject({ status: 'cancelled', active_key: null })
  await repo.restore(author, code, workId!)
  const git = vi.fn(async () => marketCommit)
  await repo.recoverPublications(git)
  expect(git).not.toHaveBeenCalled()
  expect(await repo.publication(author, code)).toMatchObject({ status: 'unlisted' })
})

test('deletion and reuse of a code cannot transfer queued work to the new resource', async t => {
  const { repo, db, workId } = await fixture(t, memory)
  const input = request()
  await repo.enqueuePublication(author, code, input, workId)
  await repo.uninstall(author, code)
  await repo.remove(author, code, workId!)
  const replacement = await repo.create(author, spec)
  expect(replacement.workId).not.toBe(workId)
  expect(await repo.publicationOperation(author, code, replacement.workId)).toBeNull()
  expect(await snapshot(db, input.requestId)).toMatchObject({ status: 'cancelled', active_key: null })
  const git = vi.fn(async () => marketCommit)
  await repo.recoverPublications(git)
  expect(git).not.toHaveBeenCalled()
})

test.for(['source', 'username'] as const)('a changed %s binding cannot redirect a pending mirror', async (binding, t) => {
  const { repo, db } = await fixture(t, memory)
  const input = request()
  await repo.enqueuePublication(author, code, input)
  await db.transaction(tx => binding === 'source'
    ? tx.run("UPDATE market_sources SET repo_url='https://git.example.org/fixtures/moved' WHERE source_code='official-skill'")
    : tx.run("UPDATE users SET username='new.author' WHERE user_id=$1", [author.userId]))
  const git = vi.fn(async () => marketCommit)
  await repo.recoverPublications(git)
  expect(git).not.toHaveBeenCalled()
  expect(await snapshot(db, input.requestId)).toMatchObject({
    status: 'superseded', last_error: 'MARKET_ITEM_CHANGED', active_key: null,
  })
  expect(await repo.publication(author, code)).toBeNull()
})

test('a retry using a coalesced ID cannot revive a cancelled publication', async t => {
  const { repo } = await fixture(t, memory)
  const first = request()
  const alias = request()
  await repo.enqueuePublication(author, code, first)
  await repo.enqueuePublication(author, code, alias)
  expect(await repo.cancelPublication(author, code, alias.requestId)).toMatchObject({ status: 'cancelled' })
  expect(await repo.enqueuePublication(author, code, alias)).toMatchObject({ status: 'cancelled' })
  expect(await repo.cancelPublication(author, code, alias.requestId)).toMatchObject({ status: 'cancelled' })
  const git = vi.fn(async () => marketCommit)
  await repo.recoverPublications(git)
  expect(git).not.toHaveBeenCalled()
})

test('the synchronous API retries a lost mirror response without replaying superseded or cancelled work', async t => {
  const { repo } = await fixture(t, memory)
  const input = request()
  const lost = async () => { throw new Error('lost mirror acknowledgement') }
  await expect(repo.publish(author, code, input, lost)).rejects.toThrow('lost mirror acknowledgement')
  const mirror = vi.fn(async () => marketCommit)
  expect(await repo.publish(author, code, input, mirror)).toMatchObject({ status: 'published' })
  expect(mirror).toHaveBeenCalledOnce()
  await repo.unlist(author, code)
  const stale = request()
  await expect(repo.publish(author, code, stale, lost)).rejects.toThrow('lost mirror acknowledgement')
  const replacement = await repo.enqueuePublication(author, code, request())
  await expect(repo.publish(author, code, stale, mirror)).rejects.toMatchObject({ status: 409 })
  await expect(repo.cancelPublication(author, code, stale.requestId)).rejects.toMatchObject({ code: 'MARKET_ITEM_CHANGED' })
  await repo.cancelPublication(author, code, replacement.requestId)
  await expect(repo.publish(author, code, replacement, mirror)).rejects.toMatchObject({ status: 409 })
  expect(mirror).toHaveBeenCalledOnce()
  expect(await repo.publication(author, code)).toMatchObject({ status: 'unlisted' })
})

test('repeated temporary failures stop after the bounded retry schedule', async t => {
  const { db, repo } = await fixture(t, memory)
  const input = request()
  await repo.enqueuePublication(author, code, input)
  const offline = vi.fn(async () => { throw new ServiceError('SKILL_GIT_UNAVAILABLE', 503) })
  for (let i = 0; i < 7; i++) {
    await due(db, input.requestId)
    await repo.recoverPublications(offline)
  }
  expect(offline).toHaveBeenCalledTimes(6)
  expect(await repo.publicationOperation(author, code)).toMatchObject({
    status: 'failed', attemptCount: 6, lastError: 'SKILL_GIT_UNAVAILABLE', nextAttemptAt: null,
  })
})

test('reports safe failure details and returns the durable attempt count on completed replays', async t => {
  const { repo, db } = await fixture(t, memory)
  const input = request()
  const report = vi.fn()
  await repo.enqueuePublication(author, code, input)
  await repo.recoverPublications(async () => {
    throw new ServiceError('SKILL_GIT_UNAVAILABLE', 503, 'sensitive details')
  }, 4, report)
  expect(report.mock.calls).toEqual([[{ requestId: input.requestId, code: 'SKILL_GIT_UNAVAILABLE', version: 1 }]])
  await due(db, input.requestId)
  await repo.recoverPublications(async () => marketCommit, 4, report)
  expect(await repo.enqueuePublication(author, code, input)).toEqual(await repo.publicationOperation(author, code))
  expect(report).toHaveBeenCalledOnce()
})

test('a slow Git transfer renews its own lease without keeping a transaction open', async t => {
  const { repo, db } = await fixture(t, memory)
  const input = request()
  await repo.enqueuePublication(author, code, input)
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  t.onTestFinished(() => { vi.useRealTimers() })
  const mirror = vi.fn(async () => 'b'.repeat(40))
  const result = await repo.publish(author, code, input, async (_owned, _version, beforePush) => {
    await vi.advanceTimersByTimeAsync(125_000)
    await new ManagedSkillRepository(db).recoverPublications(mirror)
    await beforePush()
    return marketCommit
  })
  expect(mirror).not.toHaveBeenCalled()
  expect(result.commit).toBe(marketCommit)
  expect(vi.getTimerCount()).toBe(0)
})

test.for(engines)('coalesced requests keep one task identity and receive durable receipts (%s)', async (url, t) => {
  const { repo, db } = await fixture(t, url)
  const input = request()
  const alias = request()
  const failed = request()
  await repo.enqueuePublication(author, code, failed)
  await repo.enqueuePublication(author, code, alias)
  await repo.recoverPublications(async () => { throw new ServiceError('MARKET_GIT_CREDENTIAL_INVALID', 409) })
  await repo.enqueuePublication(author, code, input)
  expect(await repo.enqueuePublication(author, code, alias)).toMatchObject({ requestId: failed.requestId, status: 'failed' })
  const next = request()
  await repo.enqueuePublication(author, code, next)
  await repo.recoverPublications(async () => marketCommit)
  expect(await repo.enqueuePublication(author, code, next)).toEqual(await repo.publicationOperation(author, code))
  expect(await db.transaction(tx => tx.rows("SELECT request_id FROM managed_package_releases WHERE package_kind='skill'"))).toHaveLength(2)
})
