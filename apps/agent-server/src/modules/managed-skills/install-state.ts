import { storage } from './records.js'
import { ServiceError } from '../../service-error.js'
import { repositorySkillKey, resolveMarketItemId } from '../../adapters/persistence/market-item-identity.js'
import type { Transaction } from '../../adapters/persistence/database.js'
import { projectSkillStorageOwner } from '../../adapters/persistence/project-skill-owner.js'
import type { GitOperation, GitOperationInput } from '../../adapters/persistence/skill-install-git-operations.js'
import { installedSkillKey } from './git-repository.js'
import { operationMetadata, type InstallationMetadata } from './install-source.js'
import { storedPath } from './install-paths.js'
import { markSkillChange } from './resource-changes.js'

export type InstallLocation = { ownerUserId: string; projectId?: string; skillKey: string }
type StoredMetadata = InstallationMetadata | { contentHash: string; sourceCode?: never }
export type InstallPin = { source: GitOperation['source']; commit: string; version: number | null;
  requestId?: string | null; metadata?: StoredMetadata | null }
export type EffectiveRow = {
  id: number | string; skill_code: string; user_id: string | null; project_id: number | string | null; skill_id: number | string | null;
  repository_item_id: number | string | null; version_number: number | null; source: InstallPin['source']; source_commit: string;
  release_request_id: string | null; installation_metadata: StoredMetadata | null
}

export function scopeFields(location: InstallLocation): Pick<GitOperationInput, 'ownerUserId' | 'scopeType' | 'scopeId' | 'skillKey'> {
  const { ownerUserId, projectId, skillKey } = location
  return { ownerUserId, skillKey, scopeType: projectId ? 'project' : 'user', scopeId: projectId ?? ownerUserId }
}

export async function effectiveKey(tx: Transaction, row: EffectiveRow) {
  if (row.skill_id !== null) return String(row.skill_id)
  if (row.repository_item_id === null) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  return repositorySkillKey(tx, String(row.repository_item_id))
}

async function skillColumn(tx: Transaction, key: string) {
  if (!key.startsWith('repo_')) return { name: storage(tx).id, value: key }
  const value = await resolveMarketItemId(tx, key.slice(5))
  return { name: 'repository_item_id', value }
}

export async function effective(tx: Transaction, location: InstallLocation) {
  const column = await skillColumn(tx, location.skillKey)
  if (!column.value) return undefined
  const scope = location.projectId ? 'project_id' : 'user_id'
  const parameter = location.projectId ? 'CAST($1 AS BIGINT)' : '$1'
  const [row] = await tx.rows<EffectiveRow>(`SELECT *, ${storage(tx).id} AS skill_id, ${storage(tx).code} AS skill_code FROM ${storage(tx).installations}
    WHERE ${scope} = ${parameter} AND ${column.name} = CAST($2 AS BIGINT)`,
    [location.projectId ?? location.ownerUserId, column.value])
  return row
}

export async function pathReference(tx: Transaction, op: GitOperation, path: string): Promise<EffectiveRow | 'pending' | undefined> {
  const [pending] = await tx.rows(`SELECT 1 FROM ${storage(tx).operations}
    WHERE target_path = $1 AND kind = 'install' AND status = 'pending' LIMIT 1`, [path])
  // Current paths carry no package key. Compare the owner's actual scope rows, including a
  // different package that has since acquired this directory. Historical paths still carry a key.
  const key = installedSkillKey(path)
  const parts = path.split('/')
  const segment = parts.length === 5 ? parts[1]! : op.ownerUserId
  const rows = await tx.rows<EffectiveRow>(`SELECT i.*, i.${storage(tx).id} AS skill_id, i.${storage(tx).code} AS skill_code FROM ${storage(tx).installations} i
    LEFT JOIN projects p ON p.id=i.project_id
    WHERE (i.user_id IN ($1,$2) OR p.owner_user_id IN ($1,$2))
      AND ($3::text IS NULL OR i.${storage(tx).code}=$3)`, [op.ownerUserId, segment, key ? null : op.skillCode ?? null])
  for (const row of rows) {
    const projectId = row.project_id === null ? undefined : String(row.project_id)
    const owner = projectId ? await projectSkillStorageOwner(tx, projectId) : row.user_id
    if (!owner || (owner !== op.ownerUserId && owner !== segment)) continue
    const skillKey = await effectiveKey(tx, row)
    if (key && key !== skillKey) continue
    if (await storedPath(tx, { skillKey, ownerUserId: owner, projectId }, row) === path) {
      return owner === op.ownerUserId ? row : 'pending'
    }
  }
  return pending ? 'pending' : undefined
}

type Activation = Pick<GitOperation, 'ownerUserId' | 'skillKey' | 'skillCode' | 'scopeId' | 'scopeType' | 'source' |
  'versionNumber' | 'sourceCommit' | 'releaseRequestId'> & { payload?: GitOperation['payload'] }

export async function samePin(tx: Transaction, current: EffectiveRow | undefined, op: Activation) {
  return !!current && current.source_commit === op.sourceCommit && current.version_number === op.versionNumber
    && current.source === op.source && current.release_request_id === op.releaseRequestId
    && await effectiveKey(tx, current) === op.skillKey
}

export async function activate(tx: Transaction, op: Activation, current: EffectiveRow | undefined, managedHash?: string) {
  if (await samePin(tx, current, op)) return
  const repository = op.source === 'repository'
  const now = tx.engine === 'postgres' ? "(now() AT TIME ZONE 'UTC')" : 'now()'
  const itemId = repository ? await resolveMarketItemId(tx, op.skillKey.slice(5)) : null
  if (repository && !itemId) throw new ServiceError('MARKET_ITEM_CHANGED', 409)
  const skillId = repository ? null : op.skillKey
  const metadata = repository ? JSON.stringify(operationMetadata({ payload: op.payload ?? {} }))
    : managedHash && storage(tx).kind === 'skill' ? JSON.stringify({ contentHash: managedHash }) : null
  if (current) {
    // Refreshing an external source keeps the original installation date.
    const stamp = repository && String(current.repository_item_id) === itemId ? '' : ', installed_at = ' + now
    await tx.run(`UPDATE ${storage(tx).installations} SET version_number=$2, source=$3, source_commit=$4,
      release_request_id=$5, ${storage(tx).id}=CAST($6 AS BIGINT), repository_item_id=CAST($7 AS BIGINT),
      installation_metadata=$8::jsonb${stamp} WHERE id=CAST($1 AS BIGINT)`,
    [String(current.id), op.versionNumber, op.source, op.sourceCommit, op.releaseRequestId, skillId, itemId, metadata])
  } else {
    await tx.run(`INSERT INTO ${storage(tx).installations}
      (scope_type,user_id,project_id,${storage(tx).id},repository_item_id,version_number,source,source_commit,release_request_id,installed_at,${storage(tx).code},installation_metadata)
      VALUES ($1,$2,CAST($3 AS BIGINT),CAST($4 AS BIGINT),CAST($5 AS BIGINT),$6,$7,$8,$9,${now},$10,$11::jsonb)`, [op.scopeType,
      op.scopeType === 'user' ? op.scopeId : null, op.scopeType === 'project' ? op.scopeId : null,
      skillId, itemId, op.versionNumber, op.source, op.sourceCommit, op.releaseRequestId, op.skillCode, metadata])
  }
  if (!repository) {
    await tx.run(`UPDATE ${storage(tx).installableVersions} SET first_installed_at=now()
      WHERE ${storage(tx).id}=CAST($1 AS BIGINT) AND version_number=$2 AND first_installed_at IS NULL`, [op.skillKey, op.versionNumber])
  }
  if (storage(tx).kind === 'skill') await markSkillChange(tx, op.ownerUserId)
}
