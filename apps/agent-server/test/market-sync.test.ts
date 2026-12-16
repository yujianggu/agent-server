import { randomBytes } from 'node:crypto'
import { ServiceError } from '../src/service-error.js'
import { MarketSourceSync } from '../src/adapters/persistence/market-sync.js'
import type { Database } from '../src/adapters/persistence/database.js'
import { expect, test, vi, type TestContext } from 'vitest'
import { isBuiltin } from 'node:module'
import { createMarketSourceSchema, marketSyncRecordSchema } from '@agent-server/protocol'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import type { RepositoryDiscovery } from '../src/modules/marketplace/source-sync-plan.js'

const actor = { userId: 'manager' }
const code = 'upstream'
const sha = (v: string) => v.repeat(40)
const discovery = (v: string): RepositoryDiscovery => ({
  commit: sha(v),
  entries: [
    {
      skillCode: 'pdf',
      title: 'PDF',
      summary: 'Example',
      authorName: null,
      repoPath: 'skills/pdf',
      contentHash: v.repeat(64),
      upstreamVersion: v,
      files: { commit: sha(v), directories: [], files: [{ path: 'SKILL.md', content: Buffer.from(v).toString('base64') }] },
    },
  ],
})
async function fixture(t: TestContext, databaseUrl?: string, kind: 'skill' | 'plugin' = 'skill') {
  const db = await openDatabase({ databaseUrl })
  t.onTestFinished(() => db.close())
  const discover = vi.fn(async (_source: unknown, _root: string, _pinned?: string, baseline?: string): Promise<RepositoryDiscovery> =>
    baseline === sha('a') ? { commit: baseline, entries: [], unchanged: true } : discovery('a'))
  const git = {
    syncExternal: vi.fn(async (): Promise<string> => sha('b')),
    externalReceipt: vi.fn(async (): Promise<string | null> => sha('b')),
    verifyExternalBase: vi.fn(async () => {}),
    read: vi.fn(async () => ({ ...discovery('a').entries[0]!.files, commit: sha('b') })),
    archive: vi.fn(async () => Buffer.from('zip')),
  }
  const store = new Store(db, undefined, undefined, { git: async () => git, pluginGit: async () => git, discover })
  await store.ensureLocalActor(actor)
  await db.transaction((tx) =>
    tx.run("UPDATE users SET platform_role='admin',username='manager' WHERE user_id=$1", [actor.userId])
  )
  const market = store.market
  const source = createMarketSourceSchema.parse({
    enabled: true,
    kind,
    sourceCode: code,
    gitProvider: 'github',
    repoUrl: 'https://github.com/demo/skills',
    defaultBranch: 'main',
    ...(kind === 'skill' ? { skillsRoot: 'skills' } : { pluginsRoot: 'plugins' }),
    name: 'Upstream',
  })
  await market.createSource(actor, source)
  const sync = market.sourceSync
  const run = async (parent?: string, force = false) => {
    const task = await sync.enqueue(actor, code, parent, force)
    await sync.process(task.id)
    return sync.record(actor, code, task.id)
  }
  return { run, db, store, market, sync, git, discover }
}

test.for([undefined, ...(isBuiltin('node:sqlite') ? ['sqlite::memory:'] : [])])(
  'source job pins a single internal revision, deduplicates requests and protects admin changes (%s)',
  async (url, t) => {
    const { run, market, sync, git, discover, db } = await fixture(t, url)
    await expect(sync.enqueue({ userId: 'other' }, code)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const task = await sync.enqueue(actor, code)
    expect((await sync.enqueue(actor, code)).id).toBe(task.id)
    expect(await sync.enqueue(actor, code, undefined, true)).toMatchObject({ id: task.id, force: false })
    expect(await market.sources(actor, 'skill', true, true)).toMatchObject([{ deletionBlocker: 'sync' }])
    await sync.process(task.id)
    const result = marketSyncRecordSchema.parse(await sync.record(actor, code, task.id))
    expect(result.task).toMatchObject({ status: 'success', createdCount: 1, afterCommit: sha('b') })
    expect(result.details[0]).toMatchObject({ action: 'create', afterVersion: 1, skillCode: 'pdf' })
    const id = result.details[0]!.marketItemId!
    expect(await market.item(actor, id)).toMatchObject({ version: 1, syncManaged: true, status: 'published' })
    expect(await sync.files(actor, id, 1)).toMatchObject({ commit: sha('b') })
    await expect(sync.files(actor, id, 2)).rejects.toMatchObject({ code: 'MARKET_ITEM_CHANGED' })
    const checked = await run()
    expect(checked.task).toMatchObject({ status: 'success', noChanges: true, totalCount: 0, upstreamCommit: sha('a'),
      beforeCommit: sha('b'), afterCommit: sha('b') })
    expect(checked.details).toEqual([])
    expect(git.syncExternal).toHaveBeenCalledTimes(1)
    await market.updateItem(actor, id, { title: 'Custom', status: 'unlisted' })
    discover.mockResolvedValue(discovery('c'))
    git.syncExternal.mockResolvedValue(sha('d'))
    git.externalReceipt.mockResolvedValue(sha('d'))
    const upgraded = await run()
    expect(upgraded.details[0]).toMatchObject({ beforeVersion: 1, afterVersion: 2, afterStatus: 'unlisted' })
    expect(await market.item(actor, id, true)).toMatchObject({ title: 'Custom', version: 2 })
    await expect(sync.files(actor, id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await market.updateItem(actor, id, { status: 'published' })
    await sync.exclude(actor, code, 'pdf', 'test')
    expect((await run()).task.skippedCount).toBe(1)
    expect((await sync.exclusions(actor, code)).items[0]?.skillCode).toBe('pdf')
    await sync.include(actor, code, 'pdf')
    expect((await sync.exclusions(actor, code)).items).toEqual([])
    const history = await sync.history(actor, code, { page: 1, limit: 10, operator: 'manager' })
    expect(history.total).toBe(4)
    expect(await db.transaction((tx) => tx.rows('SELECT id FROM managed_skills'))).toEqual([])
  }
)

test('source failure is redacted and retry creates a new audit record', async (t) => {
  const { run, discover, sync } = await fixture(t)
  discover.mockRejectedValueOnce(new Error('never echo this'))
  const failed = await run()
  expect(failed.task.status).toBe('failed')
  expect(failed.task.errorMessage).not.toContain('never echo this')
  const retry = await run(failed.task.id)
  expect(retry.task).toMatchObject({ status: 'success', parentTaskId: failed.task.id })
  expect((await sync.record(actor, code, failed.task.id)).task.status).toBe('failed')
})

async function expire(db: Database, id: string) {
  await db.transaction((tx) =>
    tx.run('UPDATE market_source_sync_tasks SET lease_until=$1 WHERE id=CAST($2 AS BIGINT)', [new Date(0), id])
  )
}

const fastDb = isBuiltin('node:sqlite') ? 'sqlite::memory:' : undefined

test('only matching successful local and upstream states can skip scanning', async t => {
  const { run, discover, market, sync, git } = await fixture(t, fastDb)
  const first = await run()
  const id = first.details[0]!.marketItemId!
  for (let i = 0; i < 2; i++) expect((await run()).task.noChanges).toBe(true)
  const forced = await run(undefined, true)
  expect(forced.task).toMatchObject({ force: true, unchangedCount: 1, status: 'success' })
  expect(forced.task.noChanges).toBeFalsy()
  expect(forced.details[0]).toMatchObject({ beforeVersion: 1, afterVersion: 1 })
  expect((await run()).task.noChanges).toBe(true)
  expect(git.syncExternal).toHaveBeenCalledTimes(1)
  await market.updateSource(actor, code, { skillsRoot: 'other' }, 'allSources')
  expect((await run()).task.unchangedCount).toBe(1)
  await sync.exclude(actor, code, 'missing')
  expect((await run()).task.unchangedCount).toBe(1)
  await sync.include(actor, code, 'missing')
  expect((await run()).task.unchangedCount).toBe(1)
  await market.updateItem(actor, id, { status: 'unlisted' })
  expect((await run()).details[0]?.afterStatus).toBe('unlisted')
  // An excluded code without a card requires checking for an orphaned Git directory.
  expect(git.syncExternal).toHaveBeenCalledTimes(2)
  discover.mockRejectedValueOnce(new ServiceError('MARKET_REPOSITORY_UNAVAILABLE', 502))
  const failed = await run()
  expect(failed.task.status).toBe('failed')
  expect((await run()).task.totalCount).toBe(1)
  expect((await run(failed.task.id)).task.totalCount).toBe(1)
  expect((await sync.history(actor, code, { page: 1, limit: 20 })).items[1]).not.toHaveProperty('configSnapshot')
})

test('partial sync, legacy snapshots and unverified Git history never provide a skip baseline', async t => {
  const { run, discover, db, git } = await fixture(t, fastDb)
  discover.mockResolvedValueOnce({ ...discovery('a'), errors: [{ repoPath: 'bad', errorCode: 'SKILL_SOURCE_INVALID', message: 'bad' }] })
  expect((await run()).task.status).toBe('partial_success')
  const full = await run()
  expect(full.task.unchangedCount).toBe(1)
  await db.transaction(tx => tx.run('UPDATE market_source_sync_tasks SET config_snapshot=NULL WHERE id=CAST($1 AS BIGINT)',
    [full.task.id]))
  expect((await run()).task.unchangedCount).toBe(1)
  git.verifyExternalBase.mockRejectedValueOnce(new ServiceError('MARKET_HISTORY_UNAVAILABLE', 503))
  expect((await run()).task.status).toBe('failed')
  expect(discover).toHaveBeenCalledTimes(3)
})
test.for(['receipt', 'late receipt', 'publishing', 'details'])(
  'recovers the original Git receipt after losing %s without rescanning or bumping twice',
  async (stage, t) => {
    const { sync, db, git, discover, market } = await fixture(t, fastDb)
    const failing: Database = {
      close: () => db.close(),
      transaction: (action) =>
        db.transaction((tx) =>
          action({
            ...tx,
            rows: tx.rows.bind(tx),
            exec: tx.exec.bind(tx),
            async run(sql, values) {
              if (
                (stage === 'details' && sql.includes('INSERT INTO market_source_sync_details')) ||
                (stage === 'publishing' && values?.includes('publishing'))
              )
                throw new Error('transaction unavailable')
              return tx.run(sql, values)
            },
          })
        ),
    }
    if (stage === 'receipt' || stage === 'late receipt') {
      git.syncExternal.mockRejectedValueOnce(new Error('push timed out'))
      git.externalReceipt.mockResolvedValue(null)
      if (stage === 'receipt') git.externalReceipt.mockRejectedValueOnce(new Error('Git temporarily offline'))
    }
    const { id } = await sync.enqueue(actor, code)
    await new MarketSourceSync(failing, { git: async () => git, discover }).process(id)
    expect((await sync.record(actor, code, id)).task.status).toBe('running')
    expect(await db.transaction((tx) => tx.rows('SELECT id FROM market_items'))).toEqual([])
    expect((await sync.enqueue(actor, code)).id).toBe(id)
    if (stage === 'details') {
      git.externalReceipt.mockResolvedValueOnce(null)
      await expire(db, id)
      await sync.process(id)
      expect((await sync.record(actor, code, id)).task.status).toBe('running')
      expect(await db.transaction(tx => tx.rows('SELECT id FROM market_items'))).toEqual([])
    }
    git.externalReceipt.mockResolvedValue(sha('b'))
    discover.mockRejectedValue(new Error('upstream now offline'))
    await expire(db, id)
    await sync.process(id)
    const result = await sync.record(actor, code, id)
    expect(result.task).toMatchObject({ status: 'success', afterCommit: sha('b'), createdCount: 1 })
    expect(await market.item(actor, result.details[0]!.marketItemId!)).toMatchObject({ version: 1 })
    expect(git.syncExternal).toHaveBeenCalledTimes(1)
    expect(discover).toHaveBeenCalledTimes(1)
  }
)

test('a takeover while the original push is in flight preserves the plan when the upstream goes offline', async (t) => {
  const { sync, db, git, discover } = await fixture(t, fastDb)
  const { id } = await sync.enqueue(actor, code)
  let resume!: () => void
  let ready!: () => void
  const pushing = new Promise<void>((resolve) => {
    ready = resolve
  })
  git.syncExternal.mockImplementationOnce(async () => {
    ready()
    await new Promise<void>((resolve) => {
      resume = resolve
    })
    return sha('b')
  })
  git.externalReceipt.mockResolvedValue(null)
  const first = sync.process(id)
  await pushing
  await expire(db, id)
  discover.mockRejectedValue(new Error('upstream not available'))
  await sync.process(id)
  resume()
  await first
  expect((await sync.record(actor, code, id)).task.status).toBe('running')
  git.externalReceipt.mockResolvedValue(sha('b'))
  await expire(db, id)
  await sync.process(id)
  expect((await sync.record(actor, code, id)).task.status).toBe('success')
  expect(git.syncExternal).toHaveBeenCalledTimes(1)
})

test('verified push failure leaves per-skill evidence and no card', async (t) => {
  const { run, git, db, sync } = await fixture(t, fastDb)
  git.syncExternal.mockRejectedValueOnce(new Error('sensitive Git detail'))
  git.externalReceipt.mockResolvedValue(null)
  const first = await run()
  expect(first.task.status).toBe('running')
  await expire(db, first.task.id)
  await sync.process(first.task.id)
  const failed = await sync.record(actor, code, first.task.id)
  expect(git.syncExternal).toHaveBeenCalledTimes(1)
  expect(git.externalReceipt).toHaveBeenCalledTimes(2)
  expect(failed.task).toMatchObject({ status: 'failed', failedCount: 1 })
  expect(failed.details[0]).toMatchObject({ status: 'failed', skillCode: 'pdf', afterVersion: null })
  expect(JSON.stringify(failed)).not.toContain('sensitive Git detail')
  expect(await db.transaction((tx) => tx.rows('SELECT id FROM market_items'))).toEqual([])
})

test('protects branch ownership after deleting a card and cleans the excluded directory on sync', async (t) => {
  const { market, run, git } = await fixture(t, fastDb)
  const id = (await run()).details[0]!.marketItemId!
  const card = await market.updateItem(actor, id, { status: 'unlisted' })
  await market.deleteItem(actor, id, { ...card, skillCode: 'pdf' })
  expect(await market.sources(actor, 'skill', true, true)).toMatchObject([{ skillCount: 0, deletionBlocker: 'history' }])
  expect((await market.sources(actor, 'skill'))[0]).not.toHaveProperty('deletionBlocker')
  await expect(market.deleteSource(actor, code)).rejects.toMatchObject({ code: 'MARKET_SOURCE_IN_USE' })
  expect((await run()).task.skippedCount).toBe(1)
  expect(git.syncExternal).toHaveBeenLastCalledWith(code, expect.any(String), sha('b'), [{ skillCode: 'pdf', files: null }])
})

test('normal upstream removal withdraws the card, then restores identical content at the same version', async (t) => {
  const { run, discover, market, git } = await fixture(t, fastDb)
  const item = discovery('a').entries[0]!
  const other = { ...item, skillCode: 'other', repoPath: 'skills/other' }
  const both = { commit: sha('a'), entries: [item, other] }
  discover.mockResolvedValue(both)
  const id = (await run()).details[0]!.marketItemId!
  discover.mockResolvedValue({ commit: sha('b'), entries: [other] })
  git.syncExternal.mockResolvedValue(sha('c'))
  git.externalReceipt.mockResolvedValue(sha('c'))
  expect((await run()).task.unlistedCount).toBe(1)
  expect(await market.item(actor, id, true)).toMatchObject({ status: 'unlisted' })
  discover.mockResolvedValue(both)
  git.syncExternal.mockResolvedValue(sha('d'))
  git.externalReceipt.mockResolvedValue(sha('d'))
  expect((await run()).task.relistedCount).toBe(1)
  expect(await market.item(actor, id)).toMatchObject({ status: 'published', version: 1 })
})

test('a visibility toggle during a scan cannot cancel the scan or change its source configuration', async t => {
  const { market, run, discover, sync } = await fixture(t, fastDb)
  discover.mockImplementationOnce(async () => {
    expect(await market.sources(actor, 'skill', true, true)).toMatchObject([{ deletionBlocker: 'sync' }])
    await expect(market.updateSource(actor, code, { enabled: false, name: 'Other' }, 'allSources'))
      .rejects.toMatchObject({ code: 'MARKET_SYNC_BUSY' })
    await market.updateSource(actor, code, { enabled: false }, 'allSources')
    return discovery('a')
  })
  const result = await run()
  expect(result.task).toMatchObject({ status: 'success', createdCount: 1 })
  const id = result.details[0]!.marketItemId!
  await expect(sync.files(actor, id, 1)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await market.sources(actor, 'skill', true, true)).toMatchObject([{ enabled: false, name: 'Upstream', publishedCount: 1 }])
  expect((await run()).task.noChanges).toBe(true)
})

test('external sync neither locks the official binding nor grants access to edit it', async (t) => {
  const key = () => randomBytes(32).toString('base64url')
  vi.stubEnv('AGENT_MARKET_TOKEN_KEY', key())
  t.onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const { market, sync } = await fixture(t, fastDb)
  const binding = {
    sourceCode: 'official',
    kind: 'skill',
    gitProvider: 'github',
    repoUrl: 'https://github.com/demo/managed',
  } as const
  const credential = { username: 'bot', token: key() }
  await market.createSource(actor, {
    ...binding,
    sourceType: 'official',
    name: 'Official',
    defaultBranch: null,
    enabled: true,
    sortOrder: 0,
    credential: { ...credential, token: key() },
  })
  const task = await sync.enqueue(actor, code)
  await market.updateSource(actor, 'official', { credential, enabled: false }, 'allSources')
  await expect(market.updateSource({ userId: 'other' }, 'official', { credential }, 'allSources')).rejects.toMatchObject({
    code: 'FORBIDDEN',
  })
  expect(await market.officialCredential(actor, binding)).toEqual(credential)
  await market.updateSource(actor, 'official', { credential, repoUrl: 'https://github.com/demo/other' }, 'allSources')
  await sync.process(task.id)
  expect((await sync.record(actor, code, task.id)).task.status).toBe('success')
  await expect(market.deleteSource(actor, 'official')).rejects.toMatchObject({ code: 'MARKET_OFFICIAL_SOURCE_DELETE_FORBIDDEN' })
})

test('a returned commit is not published before the local Git receipt is readable', async t => {
  const { run, db, git, sync, market } = await fixture(t, fastDb)
  git.externalReceipt.mockResolvedValueOnce(null)
  const first = await run()
  expect(first.task.status).toBe('running')
  expect((await market.items(actor, { kind: 'skill', limit: 10 }, true)).items).toEqual([])
  await expire(db, first.task.id)
  await sync.process(first.task.id)
  expect((await sync.record(actor, code, first.task.id)).task.status).toBe('success')
  expect(git.syncExternal).toHaveBeenCalledTimes(1)
})

test('missing local history prevents an unchanged scan from claiming success', async t => {
  const { run, git, discover } = await fixture(t, fastDb)
  expect((await run()).task.status).toBe('success')
  git.verifyExternalBase.mockRejectedValueOnce(new ServiceError('MARKET_HISTORY_UNAVAILABLE', 503))
  expect((await run()).task).toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('历史') })
  expect(git.verifyExternalBase).toHaveBeenCalledWith(code, sha('b'))
  expect(discover).toHaveBeenCalledTimes(1)
})

test('sync errors distinguish public access, scan roots, rate limits and local storage', async t => {
  const { run, discover } = await fixture(t, fastDb)
  for (const [reason, hint] of [
    ['MARKET_REPOSITORY_RATE_LIMITED', '限流'],
    ['MARKET_REPOSITORY_UNAVAILABLE', '匿名'],
    ['SKILL_ENTRY_INVALID', '目录'],
    ['MARKET_STORAGE_UNAVAILABLE', '本地'],
  ] as const) {
    discover.mockRejectedValueOnce(new ServiceError(reason, 503))
    expect((await run()).task.errorMessage).toContain(hint)
  }
})

test.for(['skill', 'plugin'] as const)('disabled %s sync and relaunch preserve manual withdrawals', async (kind, t) => {
  const { market, run, discover, sync } = await fixture(t, fastDb, kind)
  const toggle = (enabled: boolean) => market.updateSource(actor, code, { enabled }, 'allSources')
  const visible = async () => (await market.items(actor, { kind, limit: 20 })).items
  const item = discovery('a').entries[0]!
  const entries = Array.from({ length: 10 }, (_, i) => ({ ...item, skillCode: 'pdf-' + i, repoPath: 'pdf-' + i }))
  discover.mockResolvedValue({ commit: sha('a'), entries })
  await toggle(false)
  const result = await run()
  expect(result.task.createdCount).toBe(10)
  for (const detail of result.details.slice(0, 2)) {
    const id = detail.marketItemId!
    await market.updateItem(actor, id, { status: 'unlisted' })
    expect(await sync.preview(actor, code, id, 1)).toMatchObject({ commit: sha('b') })
  }
  expect(await visible()).toHaveLength(0)
  expect(await market.sources(actor, kind, true, true)).toMatchObject([{ enabled: false, skillCount: 10, publishedCount: 8 }])
  await toggle(true)
  expect(await visible()).toHaveLength(8)
  expect(discover).toHaveBeenCalledTimes(1)
  discover.mockImplementationOnce(async () => {
    await toggle(false)
    return { commit: sha('a'), entries }
  })
  expect((await run()).task.status).toBe('success')
  expect(await visible()).toHaveLength(0)
  await toggle(true)
  expect(await visible()).toHaveLength(8)
})

test('a receipt for a different commit cannot substitute the proposed snapshot', async t => {
  const { run, git, db } = await fixture(t, fastDb)
  git.externalReceipt.mockResolvedValue(sha('c'))
  const result = await run()
  expect(result.task).toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('冲突') })
  expect(await db.transaction(tx => tx.rows('SELECT id FROM market_items'))).toEqual([])
})

test('access revoked while reading files or downloading a snapshot takes effect before delivery', async t => {
  const { market, sync, run, git, db } = await fixture(t, fastDb)
  const id = (await run()).details[0]!.marketItemId!
  git.archive.mockImplementationOnce(async () => {
    await market.updateSource(actor, code, { enabled: false }, 'allSources')
    return Buffer.from('zip')
  })
  await expect(sync.archive(actor, id, 1)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  git.read.mockImplementationOnce(async () => {
    await db.transaction(tx => tx.run("UPDATE users SET platform_role='member' WHERE user_id=$1", [actor.userId]))
    return { ...discovery('a').entries[0]!.files, commit: sha('b') }
  })
  await expect(sync.preview(actor, code, id, 1)).rejects.toMatchObject({ code: 'FORBIDDEN' })
})
