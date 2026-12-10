import { ServiceError } from '../../service-error.js'
import { repositorySkillKey, resolveMarketItemId } from '../../adapters/persistence/market-item-identity.js'
import type { Transaction } from '../../adapters/persistence/database.js'
import { projectSkillStorageOwner } from '../../adapters/persistence/project-skill-owner.js'
import type { GitOperation, GitOperationInput } from '../../adapters/persistence/skill-install-git-operations.js'
import { installedSkillPath } from './git-repository.js'

export type InstallLocation = { workspaceId: string; ownerUserId: string; projectId?: string; skillKey: string }
export type InstallPin = { source: GitOperation['source']; commit: string; version: number | null;
  requestId?: string | null; draftPath?: string; legacyDraftPath?: string }
export type EffectiveRow = {
  id: number | string; workspace_id: string; user_id: string | null; project_id: number | string | null; skill_id: string | null;
  repository_item_id: number | string | null; version_number: number | null; source: InstallPin['source']; source_commit: string;
  release_request_id: string | null
}

export function scopeFields(location: InstallLocation): Pick<GitOperationInput, 'workspaceId' | 'ownerUserId' | 'scopeType' | 'scopeId' | 'skillKey'> {
  const { workspaceId, ownerUserId, projectId, skillKey } = location
  return { workspaceId, ownerUserId, skillKey, scopeType: projectId ? 'project' : 'user', scopeId: projectId ?? ownerUserId }
}

export async function effectiveKey(tx: Transaction, row: EffectiveRow) {
  return row.skill_id ?? repositorySkillKey(tx, row.workspace_id, String(row.repository_item_id))
}

export function pinPath(location: InstallLocation, pin: Pick<InstallPin, 'version' | 'commit'>) {
  return installedSkillPath(location.workspaceId, location.ownerUserId, location.skillKey,
    pin.version === null ? pin.commit : 'v' + pin.version)
}

export function storedPath(location: InstallLocation, row: EffectiveRow) {
  return pinPath(location, { version: row.version_number, commit: row.source_commit })
}

async function skillColumn(tx: Transaction, workspaceId: string, key: string) {
  if (!key.startsWith('repo_')) return { name: 'skill_id', value: key, repository: false }
  const value = await resolveMarketItemId(tx, workspaceId, key.slice(5))
  return { name: 'repository_item_id', value, repository: true }
}

export async function effective(tx: Transaction, location: InstallLocation) {
  const column = await skillColumn(tx, location.workspaceId, location.skillKey)
  if (!column.value) return undefined
  const scope = location.projectId ? 'project_id' : 'user_id'
  const parameter = location.projectId ? 'CAST($2 AS BIGINT)' : '$2'
  const [row] = await tx.rows<EffectiveRow>(`SELECT * FROM managed_skill_installations
    WHERE workspace_id = $1 AND ${scope} = ${parameter} AND ${column.name} = ${column.repository ? 'CAST($3 AS BIGINT)' : '$3'}`,
    [location.workspaceId, location.projectId ?? location.ownerUserId, column.value])
  return row
}

export async function pathReference(tx: Transaction, op: GitOperation, path: string): Promise<EffectiveRow | 'pending' | undefined> {
  const [pending] = await tx.rows(`SELECT 1 FROM skill_install_git_operations
    WHERE workspace_id = $1 AND target_path = $2 AND kind = 'install' AND status = 'pending' LIMIT 1`, [op.workspaceId, path])
  const column = await skillColumn(tx, op.workspaceId, op.skillKey)
  if (!column.value) return pending ? 'pending' : undefined
  const rows = await tx.rows<EffectiveRow>(`SELECT * FROM managed_skill_installations
    WHERE workspace_id = $1 AND ${column.name} = ${column.repository ? 'CAST($2 AS BIGINT)' : '$2'} AND (user_id = $3 OR project_id IS NOT NULL)`,
    [op.workspaceId, column.value, op.ownerUserId])
  for (const row of rows) {
    const owner = row.user_id ?? await projectSkillStorageOwner(tx, op.workspaceId, String(row.project_id))
    if (owner === op.ownerUserId && storedPath({ ...op, ownerUserId: owner }, row) === path) return row
  }
  return pending ? 'pending' : undefined
}

export function samePin(current: EffectiveRow | undefined, op: GitOperation) {
  return !!current && current.source_commit === op.sourceCommit && current.version_number === op.versionNumber
    && current.source === op.source && current.release_request_id === op.releaseRequestId
}

export async function activate(tx: Transaction, op: GitOperation, current: EffectiveRow | undefined) {
  if (samePin(current, op)) return
  const repository = op.source === 'repository'
  const now = tx.engine === 'postgres' ? "(now() AT TIME ZONE 'UTC')" : 'now()'
  if (current) {
    // Refreshing an external source keeps the original installation date.
    const stamp = repository ? '' : ', installed_at = ' + now
    await tx.run(`UPDATE managed_skill_installations SET version_number=$2, source=$3, source_commit=$4,
      release_request_id=$5${stamp} WHERE id=CAST($1 AS BIGINT)`,
    [String(current.id), op.versionNumber, op.source, op.sourceCommit, op.releaseRequestId])
  } else {
    const itemId = repository ? await resolveMarketItemId(tx, op.workspaceId, op.skillKey.slice(5)) : null
    if (repository && !itemId) throw new ServiceError('MARKET_ITEM_CHANGED', 409)
    await tx.run(`INSERT INTO managed_skill_installations
      (workspace_id,scope_type,user_id,project_id,skill_id,repository_item_id,version_number,source,source_commit,release_request_id,installed_at)
      VALUES ($1,$2,$3,CAST($4 AS BIGINT),$5,CAST($6 AS BIGINT),$7,$8,$9,$10,${now})`, [op.workspaceId, op.scopeType,
      op.scopeType === 'user' ? op.scopeId : null, op.scopeType === 'project' ? op.scopeId : null,
      repository ? null : op.skillKey, itemId, op.versionNumber, op.source, op.sourceCommit, op.releaseRequestId])
  }
  if (!repository) {
    await tx.run(`UPDATE managed_skill_installable_versions SET first_installed_at=now()
      WHERE skill_id=$1 AND version_number=$2 AND first_installed_at IS NULL`, [op.skillKey, op.versionNumber])
  }
}
