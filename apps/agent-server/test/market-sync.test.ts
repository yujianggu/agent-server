import { randomBytes } from 'node:crypto'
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
async function fixture(t: TestContext, databaseUrl?: string) {
  const db = await openDatabase({ databaseUrl })
  t.onTestFinished(() => db.close())
  const discover = vi.fn(async (): Promise<RepositoryDiscovery> => discovery('a'))
  const git = {
    syncExternal: vi.fn(async (): Promise<string> => sha('b')),
    externalReceipt: vi.fn(async (): Promise<string | null> => null),
    read: vi.fn(async () => ({ ...discovery('a').entries[0]!.files, commit: sha('b') })),
    archive: vi.fn(async () => Buffer.from('zip')),
  }
  const store = new Store(db, undefined, undefined, { git: async () => git, discover })
  await store.ensureLocalActor(actor)
  await db.transaction((tx) =>
    tx.run("UPDATE users SET platform_role='admin',username='manager' WHERE user_id=$1", [actor.userId])
  )
  const market = store.market
  const source = createMarketSourceSchema.parse({
    kind: 'skill',
    sourceCode: code,
    gitProvider: 'github',
    repoUrl: 'https://github.com/demo/skills',
    defaultBranch: 'main',
    skillsRoot: 'skills',
    name: 'Upstream',
  })
  await market.createSource(actor, source)
  const sync = market.sourceSync
  const run = async (parent?: string) => {
    const task = await sync.enqueue(actor, code, parent)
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
    await sync.process(task.id)
    const result = marketSyncRecordSchema.parse(await sync.record(actor, code, task.id))
    expect(result.task).toMatchObject({ status: 'success', createdCount: 1, afterCommit: sha('b') })
    expect(result.details[0]).toMatchObject({ action: 'create', afterVersion: 1, skillCode: 'pdf' })
    const id = result.details[0]!.marketItemId!
    expect(await market.item(actor, id)).toMatchObject({ version: 1, syncManaged: true, status: 'published' })
    expect(await sync.files(actor, id, 1)).toMatchObject({ commit: sha('b') })
    await expect(sync.files(actor, id, 2)).rejects.toMatchObject({ code: 'MARKET_ITEM_CHANGED' })
    expect((await run()).task.unchangedCount).toBe(1)
    expect(git.syncExternal).toHaveBeenCalledTimes(1)
    await market.updateItem(actor, id, { title: 'Custom', status: 'unlisted' })
    discover.mockResolvedValue(discovery('c'))
    git.syncExternal.mockResolvedValue(sha('d'))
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
      if (stage === 'receipt') git.externalReceipt.mockRejectedValueOnce(new Error('Git temporarily offline'))
    }
    const { id } = await sync.enqueue(actor, code)
    await new MarketSourceSync(failing, { git: async () => git, discover }).process(id)
    expect((await sync.record(actor, code, id)).task.status).toBe('running')
    expect(await db.transaction((tx) => tx.rows('SELECT id FROM market_items'))).toEqual([])
    expect((await sync.enqueue(actor, code)).id).toBe(id)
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
  expect((await run()).task.unlistedCount).toBe(1)
  expect(await market.item(actor, id, true)).toMatchObject({ status: 'unlisted' })
  discover.mockResolvedValue(both)
  git.syncExternal.mockResolvedValue(sha('d'))
  expect((await run()).task.relistedCount).toBe(1)
  expect(await market.item(actor, id)).toMatchObject({ status: 'published', version: 1 })
})

test('a visibility toggle during a scan cannot cancel the scan or change its source configuration', async t => {
  const { market, run, discover, sync } = await fixture(t, fastDb)
  discover.mockImplementationOnce(async () => {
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
  expect((await run()).task.unchangedCount).toBe(1)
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
  expect(await market.deleteSource(actor, 'official')).toBe('official')
})
