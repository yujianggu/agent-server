import { managedSkillCommitSchema } from '@agent-server/protocol'
import type { Transaction } from '../../adapters/persistence/database.js'
import { ServiceError } from '../../service-error.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import { ownedView, storage, packageRecords, type OwnedSkill } from './records.js'

const records = { skill: packageRecords('skill'), plugin: packageRecords('plugin') }
export type DraftCleanup = (skill: OwnedSkill, commit: string | null) => Promise<void>

function requireId(workId: string | undefined): asserts workId is string {
  if (!workId) throw new ServiceError('INVALID_INPUT', 400)
}

export async function skillUsage(tx: Transaction, id: string) {
  const [counts] = await tx.rows<{ user_count: number | string; project_count: number | string }>(
    `SELECT COUNT(user_id) AS user_count, COUNT(project_id) AS project_count
     FROM managed_package_installations WHERE package_kind = '${storage(tx).kind}' AND package_id = CAST($1 AS BIGINT)`, [id])
  // A replacement's cleanup is keyed by the new source but still refers to the old directory.
  const operations = await tx.rows<{ direct: number; payload: Record<string, unknown> }>(`SELECT
    CASE WHEN (package_key=$1 OR old_path LIKE $2 OR target_path LIKE $2
      OR old_path LIKE $3 OR target_path LIKE $3 OR old_path LIKE $4 OR target_path LIKE $4) THEN 1 ELSE 0 END AS direct,
    payload FROM package_install_git_operations WHERE package_kind = '${storage(tx).kind}' AND status = 'pending'
    AND (old_path IS NOT NULL OR package_key=$1 OR target_path LIKE $2 OR target_path LIKE $3 OR target_path LIKE $4)`,
  [id, `users/%/${id}/v%/${id}`, `%/mine/%--${id}/v%`, `%/official/%--${id}/v%`])
  const pending = operations.some(op => Number(op.direct) === 1 || op.payload.oldSkillKey === id)
  return { users: Number(counts!.user_count), projects: Number(counts!.project_count), pending }
}

export async function needsCleanup(tx: Transaction, actor: Actor, code: string, workId: string) {
  requireId(workId)
  const row = await records[storage(tx).kind].itemRow(tx, actor, code, false, 'lifecycle', workId)
  return row.draft_started_at != null || row.draft_commit != null
}

// This must commit before the first push. A lost acknowledgement cannot safely be
// treated as an empty directory, even when the last confirmed commit is unknown.
export async function beginDraftWrite(tx: Transaction, actor: Actor, code: string, workId: string) {
  requireId(workId)
  const row = await records[storage(tx).kind].itemRow(tx, actor, code, true, 'owned', workId)
  if (!row.draft_started_at) {
    await tx.run(`UPDATE managed_packages SET draft_started_at = now() WHERE package_kind = '${storage(tx).kind}' AND id = CAST($1 AS BIGINT)`, [workId])
  }
}

export async function writeDraft<T extends { commit: string }>(tx: Transaction, actor: Actor, code: string,
  workId: string, write: (item: OwnedSkill) => Promise<T>) {
  requireId(workId)
  const row = await records[storage(tx).kind].itemRow(tx, actor, code, true, 'owned', workId)
  const saved = await write(ownedView(row, storage(tx).kind))
  if (!managedSkillCommitSchema.safeParse(saved.commit).success) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  if (saved.commit !== row.draft_commit) {
    await tx.run(`UPDATE managed_packages SET draft_commit = $2 WHERE package_kind = '${storage(tx).kind}' AND id = CAST($1 AS BIGINT)`, [workId, saved.commit])
  }
  return saved
}

async function checkDisposition(tx: Transaction, id: string, archive: boolean) {
  const [card] = await tx.rows<{ status: string }>(
    `SELECT status FROM market_items WHERE kind = '${storage(tx).kind}' AND ${storage(tx).marketId} = CAST($1 AS BIGINT) AND source_type = 'official'`, [id])
  if (card?.status === 'published') throw new ServiceError('SKILL_STILL_PUBLISHED', 409)
  const [publication] = await tx.rows(
    `SELECT 1 FROM managed_package_releases WHERE package_kind = '${storage(tx).kind}' AND package_id = CAST($1 AS BIGINT) LIMIT 1`, [id])
  if (archive && (!publication || card?.status !== 'unlisted')) throw new ServiceError('SKILL_NEVER_PUBLISHED', 409)
  if (!archive && (publication || card)) throw new ServiceError('SKILL_HAS_PUBLICATION_HISTORY', 409)
  const usage = await skillUsage(tx, id)
  if (usage.pending) throw new ServiceError('SKILL_SYNC_PENDING', 409)
  if (!archive && (usage.users || usage.projects)) throw new ServiceError('SKILL_STILL_INSTALLED', 409)
}

export async function setArchived(tx: Transaction, actor: Actor, code: string, workId: string, archive: boolean) {
  requireId(workId)
  const row = await records[storage(tx).kind].itemRow(tx, actor, code, true, 'lifecycle', workId)
  if (row.deleting_at) throw new ServiceError('SKILL_DELETING', 409)
  if (!!row.archived_at === archive) return
  if (archive) await checkDisposition(tx, workId, true)
  await tx.run(`UPDATE managed_packages SET archived_at = ${archive ? 'now()' : 'NULL'} WHERE package_kind = '${storage(tx).kind}' AND id = CAST($1 AS BIGINT)`, [workId])
}

// Commit the marker before contacting Git. A retry must use the same identity and draft commit.
export async function markDeleting(tx: Transaction, actor: Actor, code: string, workId: string) {
  requireId(workId)
  const row = await records[storage(tx).kind].itemRow(tx, actor, code, true, 'lifecycle', workId)
  await checkDisposition(tx, workId, false)
  if (!row.deleting_at) await tx.run(`UPDATE managed_packages SET deleting_at = now() WHERE package_kind = '${storage(tx).kind}' AND id = CAST($1 AS BIGINT)`, [workId])
}

export async function finishDeleting(tx: Transaction, actor: Actor, code: string, workId: string, cleanup?: DraftCleanup) {
  const row = await records[storage(tx).kind].itemRow(tx, actor, code, true, 'lifecycle', workId)
  if (!row.deleting_at) throw new ServiceError('SKILL_WORK_CHANGED', 409)
  if (row.draft_started_at != null || row.draft_commit != null) {
    if (!cleanup) throw new ServiceError('SKILL_GIT_UNAVAILABLE', 503)
    try {
      await cleanup(ownedView(row, storage(tx).kind), row.draft_commit ?? null)
    } catch (error) {
      if (!(error instanceof ServiceError) || !['SKILL_SOURCE_CONFLICT', 'PLUGIN_SOURCE_CONFLICT'].includes(error.code)) throw error
      // No removal was pushed. Release the edit lock so the author can review and save the remote draft.
      await tx.run(`UPDATE managed_packages SET deleting_at = NULL WHERE package_kind = '${storage(tx).kind}' AND id = CAST($1 AS BIGINT)`, [workId])
      return false
    }
  }
  await tx.run(`DELETE FROM managed_package_versions WHERE package_kind = '${storage(tx).kind}' AND package_id = CAST($1 AS BIGINT)`, [workId])
  await tx.run(`DELETE FROM managed_packages WHERE package_kind = '${storage(tx).kind}' AND id = CAST($1 AS BIGINT) AND deleting_at IS NOT NULL`, [workId])
  return true
}
