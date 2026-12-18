import type { MarketSyncDetail, MarketItemStatus } from '@agent-server/protocol'
import { packageDirectory } from '../../modules/marketplace/repository-skill-files.js'
import {
  directoryConflict,
  planSourceSync,
  type RepositoryDiscovery,
  type SourceSyncAction,
  type SyncEntry,
} from '../../modules/marketplace/source-sync-plan.js'
import type { Transaction } from './database.js'
import { insertWithIdentity } from './generated-identity.js'
import type { Source } from './market-sync-records.js'
import { syncInputHash } from './market-sync-baseline.js'

type Card = {
  id: string | number
  skill_code: string
  title: string
  summary: string
  author_name: string | null
  repo_path: string
  repo_path_type: 'file' | 'directory'
  status: MarketItemStatus
  unlisted_reason: string | null
  version_number: number | null
  content_hash: string | null
  market_commit: string | null
  metadata_overrides: Record<string, boolean> | null
  updated_at: Date
}
type Action = Omit<SourceSyncAction, 'entry'> & { entry?: Omit<SyncEntry, 'files'> }
export type Plan = { token: string; actions: Action[]; upstream: string; verifyOnly?: boolean; cleanupDrafts?: boolean }
export type Receipt = { source: Source; plan: Plan; commit: string | null; taskId: string }

function codeColumn(source: Source) {
  return source.kind === 'plugin' ? 'plugin_code' : 'skill_code'
}

async function cards(tx: Transaction, source: Source) {
  return tx.rows<Card>(
    `SELECT id, ${codeColumn(source)} AS skill_code, title, summary, author_name, repo_path, repo_path_type,
       status, unlisted_reason, version_number, content_hash, market_commit, metadata_overrides, updated_at
    FROM market_items WHERE source_code=$1 AND kind=$2
    AND source_type='repository' ORDER BY id FOR UPDATE`,
    [source.sourceCode, source.kind]
  )
}

function existingCards(source: Source, rows: Card[]) {
  const prior = rows.map((r) => ({
    id: String(r.id),
    skillCode: r.skill_code,
    repoPath: packageDirectory({ kind: source.kind, repoPath: r.repo_path, repoPathType: r.repo_path_type }) ?? r.repo_path,
    status: r.status,
    version: r.version_number,
    contentHash: r.content_hash,
    manual: r.status === 'unlisted' && r.unlisted_reason !== 'upstream_removed' && r.unlisted_reason !== 'excluded',
  }))
  // The database reserves the literal path too, even if it is a manifest on another ref.
  const files = rows.flatMap((row, index) => row.repo_path === prior[index]!.repoPath
    ? [] : [{ id: String(row.id), repoPath: row.repo_path }])
  return { prior, conflictAt: directoryConflict([...prior, ...files]) }
}

export async function planChanges(tx: Transaction, source: Source, scan: RepositoryDiscovery, token: string) {
  const rows = await cards(tx, source)
  const { prior, conflictAt } = existingCards(source, rows)
  const excluded = await tx.rows<{ skill_code: string }>(
    `SELECT skill_code FROM market_source_item_exclusions
    WHERE source_id=CAST($1 AS BIGINT)`,
    [source.id]
  )
  const excludedCodes = new Set(excluded.map(row => row.skill_code))
  const { actions } = planSourceSync(scan, prior, excludedCodes, conflictAt)
  const cleanupDrafts = prior.some(card => card.version === null && excludedCodes.has(card.skillCode))
  const changes = actions.flatMap<{ skillCode: string; files: SyncEntry['files'] | null }>((action) => {
    const { kind, entry, current, skillCode } = action
    if (kind === 'unlist') return [{ skillCode, files: null }]
    if (!entry || (kind !== 'restore' && current?.contentHash === entry.contentHash && current.version !== null)) return []
    return [{ skillCode, files: entry.files }]
  })
  // A replacement draft has no snapshot of its own and cannot retain the deleted tree.
  if (source.lastCommit && actions.some((a) => a.kind !== 'error')) {
    const retained = new Set(prior.filter(card => card.version !== null).map(card => card.skillCode))
    for (const row of excluded) {
      if (!retained.has(row.skill_code)) changes.push({ skillCode: row.skill_code, files: null })
    }
  }
  // The durable plan is sufficient to finish publication after an acknowledged Git push.
  // File bodies exist only during discovery and in Git.
  const compact = actions.map(({ entry, ...action }) => {
    if (!entry) return action
    const { files: _, ...metadata } = entry
    return { ...action, entry: metadata }
  })
  return { changes, plan: { token, actions: compact, upstream: scan.commit, ...(cleanupDrafts && { cleanupDrafts }) } }
}

function metadata(card: Card | undefined) {
  return card ? { title: card.title, summary: card.summary, authorName: card.author_name, repoPath: card.repo_path } : null
}

async function applyCard(tx: Transaction, receipt: Receipt, action: Action, previous: Card | undefined) {
  if (action.kind === 'unlist' && previous) {
    await tx.run(
      `UPDATE market_items SET status='unlisted',unlisted_reason='upstream_removed'
      WHERE id=CAST($1 AS BIGINT)`,
      [String(previous.id)]
    )
    return { ...previous, status: 'unlisted' as const }
  }
  const e = action.entry
  if (!e || action.kind === 'unchanged') return previous
  const { source, plan, commit } = receipt
  if (!commit || !action.version) throw new Error('Missing verified market revision')
  const changed = previous?.version_number !== action.version || action.kind === 'restore'
  const pinned = changed ? commit : previous!.market_commit
  const overrides = previous?.metadata_overrides
  const title = overrides?.title ? previous!.title : e.title
  const summary = overrides?.summary ? previous!.summary : e.summary
  const author = overrides?.authorName ? previous!.author_name : e.authorName
  const state = action.kind === 'manual' ? 'unlisted' : 'published'
  const values = [
    title,
    summary,
    author,
    e.repoPath,
    action.version,
    e.contentHash,
    e.upstreamVersion,
    plan.upstream,
    pinned,
    new Date(),
  ]
  let id: string | null
  if (!previous) {
    id = await insertWithIdentity(
      tx,
      `INSERT INTO market_items
      (title,summary,author_name,repo_path,version_number,content_hash,upstream_version,upstream_commit,market_commit,
        synced_at,source_code,${codeColumn(source)},kind,source_type,repo_path_type,tags,status,published_at,sync_managed)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'repository','directory',$14,'published',$10,true)`,
      [...values, source.sourceCode, action.skillCode, source.kind, []]
    )
  } else {
    id = String(previous.id)
    await tx.run(
      `UPDATE market_items SET title=$1,summary=$2,author_name=$3,repo_path=$4,version_number=$5,
      content_hash=$6,upstream_version=$7,upstream_commit=$8,market_commit=$9,synced_at=$10,status=$11,
      unlisted_reason=$12,published_at=COALESCE(published_at,$10),sync_managed=true,
      repo_path_type='directory',repo_ref=NULL,repo_ref_type=NULL WHERE id=CAST($13 AS BIGINT)`,
      [...values, state, state === 'unlisted' ? 'manual' : null, id]
    )
  }
  const [row] = await tx.rows<Card>('SELECT * FROM market_items WHERE id=CAST($1 AS BIGINT)', [id])
  if (!row) throw new Error('Missing synchronized card')
  return row
}

function operation(a: Action): MarketSyncDetail['action'] {
  if (a.kind === 'error' || a.kind === 'excluded') return 'skip'
  if (a.kind === 'manual') return a.version === a.current?.version ? 'unchanged' : 'update'
  if (a.kind === 'restore') return 'relist'
  return a.kind
}

async function detail(tx: Transaction, taskId: string, a: Action, before?: Card, after?: Card) {
  const status = a.kind === 'error' ? 'failed' : a.kind === 'excluded' ? 'skipped' : 'success'
  const action = operation(a)
  const path = a.repoPath ?? before?.repo_path ?? ''
  await tx.run(
    `INSERT INTO market_source_sync_details
    (task_id,market_item_id,skill_code,skill_name,repo_path,action,status,before_version,after_version,
     before_status,after_status,before_content_hash,after_content_hash,before_commit,after_commit,
     before_metadata,after_metadata,error_code,message)
    VALUES (CAST($1 AS BIGINT),CAST($2 AS BIGINT),$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,$18,$19)`,
    [
      taskId,
      after ? String(after.id) : null,
      a.skillCode || null,
      after?.title ?? null,
      Buffer.byteLength(path) <= 1024 ? path : null,
      action,
      status,
      before?.version_number ?? null,
      after?.version_number ?? null,
      before?.status ?? null,
      after?.status ?? null,
      before?.content_hash ?? null,
      after?.content_hash ?? null,
      before?.market_commit ?? null,
      after?.market_commit ?? null,
      before ? JSON.stringify(metadata(before)) : null,
      // Pin the validated inventory to this exact synchronization, without retaining source files.
      after ? JSON.stringify({ ...metadata(after), ...a.entry?.plugin }) : null,
      a.errorCode ?? null,
      a.message ?? a.entry?.compatibility ?? (a.kind === 'manual' ? '保留手动下架状态' : a.kind === 'excluded' ? '已排除该作品' : null),
    ]
  )
  return status === 'failed' ? 'failed' : action
}

export async function recordFailedChanges(tx: Transaction, taskId: string, source: Source, plan: Plan, message: string) {
  const known = new Map((await cards(tx, source)).map((row) => [row.skill_code, row]))
  for (const action of plan.actions) {
    const before = known.get(action.skillCode)
    const failure: Action =
      action.kind === 'error' ? action : { ...action, kind: 'error', errorCode: 'MARKET_SYNC_WRITE_FAILED', message }
    await detail(tx, taskId, failure, before, before)
  }
}

export async function publishChanges(tx: Transaction, receipt: Receipt) {
  const { taskId, source, plan, commit } = receipt
  const rows = await cards(tx, source)
  const known = new Map(rows.map((row) => [row.skill_code, row]))
  const { conflictAt } = existingCards(source, rows)
  const counts = { create: 0, update: 0, unchanged: 0, unlist: 0, relist: 0, skip: 0, failed: 0 }
  for (const a of plan.actions) {
    const before = known.get(a.skillCode)
    if (a.current && String(before?.id) !== a.current.id) throw new Error('Market card identity changed')
    // An older durable plan may already have a verified Git receipt for a colliding path.
    // Preserve the original card and finish the other actions without replaying the push.
    const conflict = a.entry && conflictAt(a.entry.repoPath, a.current?.id)
    if (conflict) {
      const failure: Action = { kind: 'error', errorCode: 'MARKET_SYNC_CONFLICT', message: conflict,
        skillCode: a.skillCode, repoPath: a.entry?.repoPath, version: before?.version_number ?? null }
      await detail(tx, taskId, failure, before, before)
      counts.failed++
      continue
    }
    const after = await applyCard(tx, receipt, a, before)
    counts[await detail(tx, taskId, a, before, after)]++
  }
  const total = plan.actions.length
  const status = !counts.failed ? 'success' : counts.failed === total ? 'failed' : 'partial_success'
  // Replaying an old receipt does not prove that its plan cleaned up a replacement draft.
  const snapshot = status === 'success'
    ? { ...source, syncInputHash: await syncInputHash(tx, source, plan.cleanupDrafts === true) } : source
  const now = new Date()
  await tx.run(
    `UPDATE market_source_sync_tasks SET status=$2,phase='finished',after_commit=$3,total_count=$4,
    created_count=$5,updated_count=$6,unchanged_count=$7,unlisted_count=$8,relisted_count=$9,skipped_count=$10,
    failed_count=$11,finished_at=$12,lease_until=NULL,worker_id=NULL,plan=NULL,error_message=$13,
    config_snapshot=$14::jsonb WHERE id=CAST($1 AS BIGINT)`,
    [
      taskId,
      status,
      commit,
      total,
      counts.create,
      counts.update,
      counts.unchanged,
      counts.unlist,
      counts.relist,
      counts.skip,
      counts.failed,
      now,
      counts.failed ? '部分作品未同步，请查看明细。' : null,
      JSON.stringify(snapshot),
    ]
  )
  if (status === 'failed') {
    // A verified write advances the Git base even when no card could be published.
    await tx.run("UPDATE market_sources SET sync_status='failed',last_market_commit=$2 WHERE source_code=$1",
      [source.sourceCode, commit])
  } else {
    await tx.run(
      `UPDATE market_sources SET sync_status=$2,last_sync_commit=$3,last_market_commit=$4,last_synced_at=$5
      WHERE source_code=$1`,
      [source.sourceCode, status, plan.upstream, commit, now]
    )
  }
}
