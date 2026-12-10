import { insertWithIdentity, type IdentityRow } from './generated-identity.js'
import { StoreError } from './model.js'
import type { Transaction } from './database.js'

export type GitOperationInput = {
  workspaceId: string
  ownerUserId: string
  scopeType: 'user' | 'project'
  scopeId: string
  skillKey: string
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

type Location = Pick<GitOperationInput, 'workspaceId' | 'scopeType' | 'scopeId' | 'skillKey'>
type OperationRow = {
  id: number | string; workspace_id: string; owner_user_id: string
  scope_type: GitOperationInput['scopeType']; scope_id: string; skill_key: string
  kind: GitOperationInput['kind']; source: GitOperationInput['source']; source_commit: string | null
  version_number: number | null; release_request_id: string | null; old_path: string | null
  target_path: string | null; payload: Record<string, unknown>; status: GitOperation['status']
}

const locationPredicate = '(workspace_id, scope_type, scope_id, skill_key) = ($1, $2, $3, $4)'

function locationValues(location: Location) {
  return [location.workspaceId, location.scopeType, location.scopeId, location.skillKey]
}

// The same workspace owns every mutable install path and every installation referring to it.
// SQLite's BEGIN IMMEDIATE already serializes these operations; other engines take this row lock.
export async function lockInstallWorkspace(tx: Transaction, workspaceId: string): Promise<void> {
  const [workspace] = await tx.rows('SELECT id FROM workspaces WHERE workspace_id = $1 FOR UPDATE', [workspaceId])
  if (!workspace) throw new StoreError('FORBIDDEN', 403)
}

export async function latestGitOperationId(tx: Transaction, location: Location): Promise<string | null> {
  const [row] = await tx.rows<IdentityRow>(`SELECT id FROM skill_install_git_operations
    WHERE ${locationPredicate} AND kind <> 'cleanup' ORDER BY id DESC LIMIT 1`, locationValues(location))
  return row ? String(row.id) : null
}

async function insert(tx: Transaction, input: GitOperationInput): Promise<string> {
  const id = await insertWithIdentity(tx, `INSERT INTO skill_install_git_operations
    (workspace_id, owner_user_id, scope_type, scope_id, skill_key, kind, source, source_commit,
     version_number, release_request_id, old_path, target_path, payload, next_attempt_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14)`,
    [input.workspaceId, input.ownerUserId, input.scopeType, input.scopeId, input.skillKey,
      input.kind, input.source, input.sourceCommit, input.versionNumber, input.releaseRequestId, input.oldPath,
      input.targetPath, JSON.stringify(input.payload), new Date()])
  if (!id) throw new Error('Expected new skill Git operation ID')
  return id
}

/** Call under lockInstallWorkspace in the transaction recording the business intent. */
export async function insertGitOperation(tx: Transaction, input: GitOperationInput): Promise<string> {
  if (input.kind === 'cleanup') return insert(tx, input)
  const pending = await tx.rows<{ old_path: string | null; target_path: string | null }>(
    `SELECT old_path, target_path FROM skill_install_git_operations WHERE ${locationPredicate}
      AND kind <> 'cleanup' AND status = 'pending'`, locationValues(input))
  if (pending.length) {
    await tx.run(`UPDATE skill_install_git_operations SET status = 'superseded'
      WHERE ${locationPredicate} AND kind <> 'cleanup' AND status = 'pending'`, locationValues(input))
    // Git can have completed just before a crash or before the final database commit.
    // A separate reference-checked cleanup must outlive the superseded operation.
    await queueCleanups(tx, input, pending.flatMap(row => [row.old_path, row.target_path]))
  }
  return insert(tx, input)
}

export async function getGitOperation(tx: Transaction, operationId: string): Promise<GitOperation | undefined> {
  const [row] = await tx.rows<OperationRow>('SELECT * FROM skill_install_git_operations WHERE id = CAST($1 AS BIGINT)', [operationId])
  if (!row) return undefined
  return {
    id: String(row.id), workspaceId: row.workspace_id, ownerUserId: row.owner_user_id,
    scopeType: row.scope_type, scopeId: row.scope_id, skillKey: row.skill_key, kind: row.kind,
    source: row.source, sourceCommit: row.source_commit, versionNumber: row.version_number,
    releaseRequestId: row.release_request_id, oldPath: row.old_path, targetPath: row.target_path,
    payload: row.payload, status: row.status,
  }
}

async function queueCleanups(tx: Transaction, input: GitOperationInput, paths: (string | null)[]) {
  for (const path of new Set(paths)) {
    if (path) await insert(tx, { ...input, kind: 'cleanup', oldPath: path, targetPath: null, payload: { verify: true } })
  }
}

/** Cancel an invalidated intent under the same workspace lock as a new intent. */
export async function cancelGitOperation(tx: Transaction, operationId: string): Promise<void> {
  const operation = await getGitOperation(tx, operationId)
  if (!operation || operation.status !== 'pending' || operation.kind === 'cleanup') return
  await tx.run("UPDATE skill_install_git_operations SET status = 'superseded' WHERE id = CAST($1 AS BIGINT)", [operationId])
  await queueCleanups(tx, operation, [operation.oldPath, operation.targetPath])
}

export async function finishGitOperation(tx: Transaction, operationId: string): Promise<void> {
  await tx.run(`UPDATE skill_install_git_operations SET status = 'complete', last_error = NULL
    WHERE id = CAST($1 AS BIGINT) AND status = 'pending'`, [operationId])
}

export async function failGitOperation(tx: Transaction, operationId: string, error: string): Promise<void> {
  const [row] = await tx.rows<{ attempt_count: number }>(
    "SELECT attempt_count FROM skill_install_git_operations WHERE id = CAST($1 AS BIGINT) AND status = 'pending' FOR UPDATE", [operationId])
  if (!row) return
  const delay = Math.min(300_000, 1000 * 2 ** Math.min(row.attempt_count, 9))
  await tx.run(`UPDATE skill_install_git_operations SET attempt_count = attempt_count + 1,
    next_attempt_at = $2, last_error = $3 WHERE id = CAST($1 AS BIGINT) AND status = 'pending'`,
    [operationId, new Date(Date.now() + delay), Array.from(error).slice(0, 500).join('')])
}

export async function pendingGitOperations(tx: Transaction, limit: number): Promise<string[]> {
  const rows = await tx.rows<IdentityRow>(`SELECT id FROM skill_install_git_operations
    WHERE status = 'pending' AND (attempt_count = 0 OR next_attempt_at <= $2) ORDER BY next_attempt_at, id LIMIT $1`, [limit, new Date()])
  return rows.map(row => String(row.id))
}
