import { createHash, randomUUID } from 'node:crypto'
import type { ManagedSkillPublishInput, PublicationOperation } from '@agent-server/protocol'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { ServiceError } from '../../service-error.js'
import type { PackageKind } from './records.js'

type Snapshot = { remote: string; draftPath: string; listing: string | null }
export type PublicationJob = {
  id: string | number; resource_id: string | number; resource_code: string; owner_user_id: string
  request_id: string; version_number: number; category_id: string; draft_commit: string; market_commit: string | null
  source_code: string; target_path: string; payload: Snapshot & { aliases: string[] }
  status: PublicationOperation['status']; lease_token: string | null; lease_until: Date | null
  next_attempt_at: Date; attempt_count: number; last_error: string | null; active_key: string | null
}

const leaseMs = 120_000
const delays = [10_000, 30_000, 60_000, 300_000, 900_000]
const obsolete = () => new ServiceError('MARKET_ITEM_CHANGED', 409)
const busy = () => new ServiceError('PUBLICATION_IN_PROGRESS', 409)
const byId = 'id = CAST($1 AS BIGINT)'
const byWork = 'resource_type = $1 AND resource_id = CAST($2 AS BIGINT)'
const release = 'lease_token = NULL, lease_until = NULL, active_key = NULL'

export function operationView(row: PublicationJob): PublicationOperation {
  return {
    requestId: row.request_id, version: row.version_number, categoryId: row.category_id, status: row.status,
    attemptCount: row.attempt_count, lastError: row.last_error,
    nextAttemptAt: row.active_key && !row.lease_token ? row.next_attempt_at.toISOString() : null,
  }
}

export function targetKey(kind: PackageKind, source: string, path: string) {
  return createHash('sha256').update(JSON.stringify([kind, source, path])).digest('hex')
}

export async function requestJob(tx: Transaction, kind: PackageKind, id: string, requestId: string) {
  const [job] = await tx.rows<PublicationJob>(`SELECT * FROM market_publication_operations WHERE ${byWork}
    AND request_id = $3 FOR UPDATE`, [kind, id, requestId])
  if (job) return job
  const contains = tx.engine === 'sqlite'
    ? "EXISTS (SELECT 1 FROM json_each(payload, '$.aliases') a WHERE a.value = $3)"
    : tx.engine === 'mysql' ? "JSON_CONTAINS(payload, JSON_QUOTE($3), '$.aliases')"
      : "jsonb_exists(payload->'aliases', $3::text)"
  const [merged] = await tx.rows<PublicationJob>(`SELECT * FROM market_publication_operations
    WHERE ${byWork} AND ${contains} LIMIT 1 FOR UPDATE`, [kind, id, requestId])
  return merged
}

export async function latestJob(tx: Transaction, kind: PackageKind, id: string) {
  const [job] = await tx.rows<PublicationJob>(`SELECT * FROM market_publication_operations WHERE ${byWork}
    ORDER BY id DESC LIMIT 1`, [kind, id])
  return job
}

export async function cancelJob(tx: Transaction, kind: PackageKind, id: string, requestId?: string) {
  const [active] = await tx.rows<PublicationJob>(`SELECT * FROM market_publication_operations WHERE ${byWork}
    AND active_key IS NOT NULL FOR UPDATE`, [kind, id])
  if (!active) {
    if (!requestId) return null
    const latest = await latestJob(tx, kind, id)
    if (latest && latest.request_id !== requestId && !latest.payload.aliases.includes(requestId)) throw obsolete()
    return latest ? operationView(latest) : null
  }
  if (requestId && requestId !== active.request_id && !active.payload.aliases.includes(requestId)) throw obsolete()
  await tx.run(`UPDATE market_publication_operations SET status = 'cancelled', ${release} WHERE ${byId}`, [active.id])
  return operationView({ ...active, status: 'cancelled', active_key: null })
}

// The caller holds the source and work locks. Coalesced request IDs get their own release receipts.
export async function existingJob(tx: Transaction, kind: PackageKind, id: string, input: ManagedSkillPublishInput, key: string, synchronous: boolean) {
  // Lock the active operation before checking aliases, including when a worker is marking it failed.
  const [active] = await tx.rows<PublicationJob>('SELECT * FROM market_publication_operations WHERE active_key = $1 FOR UPDATE', [key])
  const prior = await requestJob(tx, kind, id, input.requestId)
  if (prior) {
    if (prior.version_number !== input.version || prior.category_id !== input.categoryId) throw new ServiceError('IDEMPOTENCY_CONFLICT', 409)
    // The synchronous API historically allowed an explicit retry after a lost mirror response.
    // Never reopen cancelled, superseded or superseded-by-a-newer-request work.
    if (synchronous && prior.status === 'failed' && prior.last_error === 'PUBLICATION_FAILED'
        && (await latestJob(tx, kind, id))?.id === prior.id) {
      if (active) throw busy()
      await tx.run(`UPDATE market_publication_operations SET active_key = $2, status = 'pending',
        next_attempt_at = $3 WHERE ${byId}`, [prior.id, key, new Date()])
      return lockJob(tx, prior.id)
    }
    return prior
  }
  if (!active) return
  if (String(active.resource_id) !== id || 'commit' in input) throw busy()
  if (active.version_number !== input.version || active.category_id !== input.categoryId) throw busy()
  const payload = { ...active.payload, aliases: [...active.payload.aliases, input.requestId] }
  await tx.run(`UPDATE market_publication_operations SET payload = $2::jsonb WHERE ${byId}`, [active.id, JSON.stringify(payload)])
  return active
}

export async function insertJob(tx: Transaction, kind: PackageKind, input: ManagedSkillPublishInput,
  plan: { id: string; code: string; owner: string; source: string; draft: string; path: string; snapshot: Snapshot; key: string }, commit?: string) {
  await tx.run(`INSERT INTO market_publication_operations (resource_type, resource_id, resource_code, owner_user_id,
    request_id, source_code, version_number, category_id, draft_commit, target_path, next_attempt_at,
    payload, active_key, status, market_commit) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15)`,
  [kind, plan.id, plan.code, plan.owner, input.requestId, plan.source, input.version, input.categoryId, plan.draft,
    plan.path, new Date(), JSON.stringify({ ...plan.snapshot, aliases: [] }), commit ? null : plan.key, commit ? 'completed' : 'pending', commit ?? null])
  return (await latestJob(tx, kind, plan.id))!
}

export function dueJobs(db: Database, kind: PackageKind, limit: number) {
  return db.transaction(tx => tx.rows<PublicationJob>(`SELECT * FROM market_publication_operations
    WHERE resource_type = $1 AND status IN ('pending','running','git_completed') AND active_key IS NOT NULL
    AND next_attempt_at <= $2 AND (lease_until IS NULL OR lease_until <= $2)
    ORDER BY next_attempt_at, id LIMIT $3`, [kind, new Date(), limit]))
}

async function lockJob(tx: Transaction, id: PublicationJob['id']) {
  const [row] = await tx.rows<PublicationJob>(`SELECT * FROM market_publication_operations WHERE ${byId} FOR UPDATE`, [id])
  if (!row) throw obsolete()
  return row
}

export function claimJob(db: Database, id: PublicationJob['id'], synchronous: boolean) {
  return db.transaction(async tx => {
    const row = await lockJob(tx, id)
    if (!row.active_key || (!synchronous && row.next_attempt_at.getTime() > Date.now()) || (row.lease_until && row.lease_until.getTime() > Date.now())) return
    const status = row.market_commit ? 'git_completed' : 'running'
    const token = randomUUID()
    const until = new Date(Date.now() + leaseMs)
    await tx.run(`UPDATE market_publication_operations SET status = $2, lease_token = $3, lease_until = $4,
      attempt_count = attempt_count + 1 WHERE ${byId}`, [id, status, token, until])
    return lockJob(tx, id)
  })
}

function ownsLease(row: PublicationJob, job: PublicationJob) {
  return row.active_key && row.lease_token === job.lease_token && row.lease_until && row.lease_until.getTime() > Date.now()
}

export async function requireLease(tx: Transaction, job: PublicationJob) {
  const current = await lockJob(tx, job.id)
  if (!ownsLease(current, job)) throw obsolete()
  return current
}

// Large transfers and a busy shared branch can outlast the original claim.
// Renewal never revives an expired lease or holds a connection while Git runs.
export async function whileLeased<T>(db: Database, job: PublicationJob, transfer: () => Promise<T>) {
  let renewing: Promise<void> | undefined
  let deadline = job.lease_until!.getTime()
  const timer = setInterval(() => {
    if (renewing) return
    renewing = db.transaction(async tx => {
      const row = await lockJob(tx, job.id)
      if (!ownsLease(row, job)) return clearInterval(timer)
      const until = Date.now() + leaseMs
      await tx.run(`UPDATE market_publication_operations SET lease_until = $2 WHERE ${byId}`, [job.id, new Date(until)])
      deadline = until
    }).catch(() => {
      // A transient outage may clear before the next tick. Push and completion both recheck the lease.
      if (Date.now() >= deadline) clearInterval(timer)
    }).finally(() => { renewing = undefined })
  }, leaseMs / 3)
  try { return await transfer() }
  finally {
    clearInterval(timer)
    await renewing
  }
}

export async function recordMirror(db: Database, job: PublicationJob, commit: string) {
  const accepted = await db.transaction(async tx => {
    const row = await lockJob(tx, job.id)
    if (!ownsLease(row, job)) {
      // Cancellation can race an already accepted push. Retain evidence without restoring visibility.
      if (row.status === 'cancelled' && !row.market_commit && row.attempt_count === job.attempt_count) {
        await tx.run(`UPDATE market_publication_operations SET market_commit = $2 WHERE ${byId}`, [job.id, commit])
      }
      return false
    }
    if (row.market_commit && row.market_commit !== commit) throw obsolete()
    await tx.run(`UPDATE market_publication_operations SET status = 'git_completed', market_commit = $2,
      lease_until = $3 WHERE ${byId}`, [job.id, commit, new Date(Date.now() + leaseMs)])
    return true
  })
  if (!accepted) throw obsolete()
}

export async function completeJob(tx: Transaction, job: PublicationJob) {
  await tx.run(`UPDATE market_publication_operations SET status = 'completed', last_error = NULL, ${release} WHERE ${byId}`, [job.id])
}

export function publicationErrorCode(error: unknown) {
  return error instanceof ServiceError && /^[A-Z][A-Z0-9_]{0,127}$/.test(error.code) ? error.code : 'PUBLICATION_FAILED'
}

export function failJob(db: Database, job: PublicationJob, error: unknown, commit?: string) {
  return db.transaction(async tx => {
    const row = await lockJob(tx, job.id)
    if (!ownsLease(row, job)) return
    const code = publicationErrorCode(error)
    const recorded = row.market_commit ?? commit
    const temporary = error instanceof ServiceError ? error.status >= 500 : !!recorded
    const retry = temporary && (!!recorded || row.attempt_count <= delays.length)
    const status = retry ? (recorded ? 'git_completed' : 'pending')
      : ['SKILL_LATEST_VERSION_REQUIRED', 'MARKET_ITEM_CHANGED', 'SKILL_WORK_CHANGED'].includes(code) ? 'superseded' : 'failed'
    const delay = delays[Math.min(delays.length, row.attempt_count) - 1]!
    await tx.run(`UPDATE market_publication_operations SET status = $2, last_error = $3, next_attempt_at = $4,
      active_key = $5, market_commit = $6, lease_token = NULL, lease_until = NULL WHERE ${byId}`,
    [job.id, status, code, new Date(Date.now() + delay), retry ? row.active_key : null, recorded ?? null])
  })
}
