import { storage } from '../../modules/managed-skills/records.js'
import { insertWithIdentity, type IdentityRow } from './generated-identity.js'
import type { Transaction } from './database.js'

export type GitOperationInput = {
  ownerUserId: string
  scopeType: 'user' | 'project' | 'system'
  scopeId: string
  skillKey: string
  skillCode?: string | null
  kind: 'install' | 'remove' | 'cleanup'
  source: 'mine' | 'market' | 'repository'
  sourceCommit: string | null
  versionNumber: number | null
  releaseRequestId: string | null
  oldPath: string | null
  targetPath: string | null
  payload: Record<string, unknown>
}

export type GitOperation = GitOperationInput & {
  id: string
  status: 'pending' | 'complete' | 'superseded'
}

type Location = Pick<GitOperationInput, 'scopeType' | 'scopeId' | 'skillKey'>
type OperationRow = {
  id: number | string; owner_user_id: string
  scope_type: GitOperationInput['scopeType']; scope_id: string; package_key: string; package_code: string | null
  kind: GitOperationInput['kind']; source: GitOperationInput['source']; source_commit: string | null
  version_number: number | null; release_request_id: string | null; old_path: string | null
  target_path: string | null; payload: Record<string, unknown>; status: GitOperation['status']
}

// A single journal holds independent queues. Scope ID, package code and Git path can
// all coincide across the two repositories. Even ID-based requests must stay in this queue.
function queuePredicate(tx: Transaction) {
  return `package_kind='${storage(tx).kind}'`
}

function operationPredicate(tx: Transaction) {
  return `${queuePredicate(tx)} AND id=CAST($1 AS BIGINT)`
}

function locationValues(location: Location) {
  return [location.scopeType, location.scopeId, location.skillKey]
}

// Serialize only short intent, path claim and activation transactions across instances.
export async function lockInstallCatalog(tx: Transaction): Promise<void> {
  // Initialization guarantees exactly one schema marker in every configured database.
  const [marker] = await tx.rows('SELECT id FROM schema_migrations FOR UPDATE')
  if (!marker) throw new Error('Missing database schema version')
}

export async function latestGitOperationId(tx: Transaction, location: Location): Promise<string | null> {
  const [row] = await tx.rows<IdentityRow>(`SELECT id FROM package_install_git_operations
    WHERE ${queuePredicate(tx)} AND (scope_type, scope_id, package_key) = ($1, $2, $3)
      AND kind IN ('install','remove') ORDER BY id DESC LIMIT 1`, locationValues(location))
  return row ? String(row.id) : null
}

type ProjectionOperation = Pick<GitOperationInput, 'kind' | 'source' | 'payload'>

function cleanupOwner(op: ProjectionOperation): Pick<GitOperationInput, 'skillKey' | 'source'> | undefined {
  const { oldSource, oldSkillKey: skillKey, verifyTarget } = op.payload
  // Verification of an attempted target always belongs to the incoming pin.
  if (op.kind !== 'cleanup' || verifyTarget === true || typeof skillKey !== 'string') return
  if (oldSource === 'mine' || oldSource === 'market' || oldSource === 'repository') return { skillKey, source: oldSource }
  // Older rows retained the incoming pin. Only the old key distinguishes the two Git stores.
  if (skillKey.startsWith('repo_')) return { skillKey, source: 'repository' }
  return { skillKey, source: op.source === 'market' ? 'market' : 'mine' }
}

export function isExternalProjection(op: ProjectionOperation) {
  return (cleanupOwner(op)?.source ?? op.source) === 'repository'
}

async function insert(tx: Transaction, intent: GitOperationInput): Promise<string> {
  // A compensating action never inherits the original writer's ownership.
  const { pathLease: _lease, ...payload } = intent.payload
  const previous = cleanupOwner(intent)
  const input = previous ? { ...intent, ...previous, versionNumber: null, sourceCommit: null, releaseRequestId: null,
    payload: { verify: intent.payload.verify === true } } : { ...intent, payload }
  const id = await insertWithIdentity(tx, `INSERT INTO package_install_git_operations
    (package_kind, owner_user_id, scope_type, scope_id, package_key, kind, source, source_commit,
     version_number, release_request_id, old_path, target_path, payload, next_attempt_at, package_code, status)
    VALUES ('${storage(tx).kind}', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15)`,
    [input.ownerUserId, input.scopeType, input.scopeId, input.skillKey,
      input.kind, input.source, input.sourceCommit, input.versionNumber, input.releaseRequestId, input.oldPath,
      input.targetPath, JSON.stringify(input.payload), new Date(), input.skillCode ?? null, 'pending'])
  if (!id) throw new Error('Expected new package Git operation ID')
  return id
}

const matchingIntent = `scope_type=$1 AND scope_id=$2 AND (package_key=$3 OR package_code=$4)
  AND kind IN ('install','remove')`

export async function latestIntent(tx: Transaction, location: Location, code: string) {
  const [row] = await tx.rows<IdentityRow>(`SELECT id FROM package_install_git_operations
    WHERE ${queuePredicate(tx)} AND ${matchingIntent} ORDER BY id DESC LIMIT 1`, [...locationValues(location), code])
  return row ? String(row.id) : null
}

/** Call under lockInstallCatalog in the transaction recording the business intent. */
export async function insertGitOperation(tx: Transaction, input: GitOperationInput): Promise<string> {
  if (input.kind === 'cleanup') return insert(tx, input)
  const pending = await tx.rows<IdentityRow>(
    `SELECT id FROM package_install_git_operations WHERE ${queuePredicate(tx)} AND ${matchingIntent} AND status='pending'`,
    [...locationValues(input), input.skillCode ?? null])
  for (const row of pending) await cancelGitOperation(tx, String(row.id))
  return insert(tx, input)
}

export async function getGitOperation(tx: Transaction, operationId: string): Promise<GitOperation | undefined> {
  const [row] = await tx.rows<OperationRow>(`SELECT * FROM package_install_git_operations
    WHERE ${operationPredicate(tx)}`, [operationId])
  if (!row) return undefined
  return {
    id: String(row.id), ownerUserId: row.owner_user_id,
    scopeType: row.scope_type, scopeId: row.scope_id, skillKey: row.package_key, skillCode: row.package_code, kind: row.kind,
    source: row.source, sourceCommit: row.source_commit, versionNumber: row.version_number,
    releaseRequestId: row.release_request_id, oldPath: row.old_path, targetPath: row.target_path,
    payload: row.payload, status: row.status,
  }
}

async function queueCleanups(tx: Transaction, input: GitOperationInput, paths: (string | null)[]) {
  // A local-only plugin can be backfilled to the same relative path on the
  // official branch. Keep the attempted snapshot for a conditional removal.
  const officialCopy = storage(tx).kind === 'plugin' && input.source === 'repository'
    && input.payload.projectionTarget === 'official'
  for (const path of new Set(paths)) {
    if (path) await insert(tx, { ...input, kind: 'cleanup', oldPath: path, targetPath: null,
      payload: { ...input.payload, verify: true, verifyTarget: path === input.targetPath && (path !== input.oldPath || officialCopy) } })
  }
}

/** Cancel an invalidated intent under the same catalog lock as a new intent. */
export async function cancelGitOperation(tx: Transaction, operationId: string,
  options: { invalidEntry?: boolean } = {}): Promise<void> {
  const operation = await getGitOperation(tx, operationId)
  if (!operation || operation.status !== 'pending' || operation.kind === 'cleanup') return
  await tx.run(`UPDATE package_install_git_operations SET status = 'superseded' WHERE ${operationPredicate(tx)}`, [operationId])
  // An immutable pin with an invalid entry or incompatible package cannot have reached the Git write.
  // Re-reading it in a verification job would fail permanently and block card maintenance.
  if (!options.invalidEntry) await queueCleanups(tx, operation, [operation.oldPath, operation.targetPath])
}

export async function finishGitOperation(tx: Transaction, operation: string | GitOperation): Promise<void> {
  // A legacy completed external install only proves a write to the local market repository.
  const id = typeof operation === 'string' ? operation : operation.id
  const payload = typeof operation !== 'string' && operation.kind === 'install'
    && operation.source === 'repository'
    ? JSON.stringify({ ...operation.payload, installedRepository: 'official' }) : undefined
  await tx.run(`UPDATE package_install_git_operations SET status = 'complete', last_error = NULL${payload ? ', payload=$2::jsonb' : ''}
    WHERE ${operationPredicate(tx)} AND status = 'pending'`, payload ? [id, payload] : [id])
}

// Waiting for another scope's install uses the same backoff without recording a Git failure.
export async function scheduleGitRetry(tx: Transaction, operationId: string, error: string | null): Promise<void> {
  const [row] = await tx.rows<{ attempt_count: number }>(
    `SELECT attempt_count FROM package_install_git_operations
      WHERE ${operationPredicate(tx)} AND status = 'pending' FOR UPDATE`, [operationId])
  if (!row) return
  const delay = Math.min(300_000, 1000 * 2 ** Math.min(row.attempt_count, 9))
  await tx.run(`UPDATE package_install_git_operations SET attempt_count = attempt_count + 1,
    next_attempt_at = $2, last_error = $3 WHERE ${operationPredicate(tx)} AND status = 'pending'`,
    [operationId, new Date(Date.now() + delay), error === null ? null : Array.from(error).slice(0, 500).join('')])
}

export async function pendingGitOperations(tx: Transaction, limit: number): Promise<string[]> {
  const rows = await tx.rows<IdentityRow>(`SELECT id FROM package_install_git_operations
    WHERE ${queuePredicate(tx)} AND status = 'pending' AND next_attempt_at <= $2 ORDER BY next_attempt_at, id LIMIT $1`, [limit, new Date()])
  return rows.map(row => String(row.id))
}

// A process may die between a push and SQL confirmation. The durable intent remains
// recoverable at expiry. Superseding an intent must not free a path still being written.
const pathLeaseMs = 120_000

export function ownsPathLease(op: GitOperation, token: string) {
  return (op.payload.pathLease as { token?: string } | undefined)?.token === token
}

export function validPathLease(op: GitOperation, token?: string) {
  const lease = op.payload.pathLease as { token?: string; until?: number } | undefined
  return !!lease && (token === undefined || ownsPathLease(op, token)) && Number(lease.until) > Date.now()
}

export async function reservePath(tx: Transaction, op: GitOperation, path: string, token: string) {
  const writers = await tx.rows<{ payload: GitOperation['payload'] }>(`SELECT payload FROM package_install_git_operations
    WHERE ${queuePredicate(tx)} AND status IN ('pending','superseded') AND (target_path=$1 OR (target_path IS NULL AND old_path=$1))
      AND next_attempt_at > $2 FOR UPDATE`, [path, new Date()])
  if (writers.some(row => row.payload.pathLease)) return false
  await renewPath(tx, op, token)
  return true
}

export async function renewPath(tx: Transaction, op: GitOperation, token: string) {
  const until = Date.now() + pathLeaseMs
  // The first renewal follows source validation, immediately before the write.
  // Merely reserving a path to read a legacy pin cannot authorize its deletion.
  const official = op.scopeType !== 'system' && op.kind === 'install' && op.source === 'repository'
    && storage(tx).kind === 'plugin' && ownsPathLease(op, token)
  const payload = { ...op.payload, ...(official && { projectionTarget: 'official' }), pathLease: { token, until } }
  await tx.run(`UPDATE package_install_git_operations SET payload=$2::jsonb, next_attempt_at=$3
    WHERE ${operationPredicate(tx)} AND status='pending'`, [op.id, JSON.stringify(payload), new Date(until)])
}

export async function releasePath(tx: Transaction, op: GitOperation) {
  const { pathLease: _lease, ...payload } = op.payload
  await tx.run(`UPDATE package_install_git_operations SET payload=$2::jsonb, next_attempt_at=$3
    WHERE ${operationPredicate(tx)}`, [op.id, JSON.stringify(payload), new Date()])
  return { ...op, payload }
}
