import { marketSkillCodeSchema, systemPackageMetadata, type SystemSkillMetadata } from '@agent-server/protocol'
import type { Transaction } from '../../adapters/persistence/database.js'
import { insertGitOperation, type GitOperation } from '../../adapters/persistence/skill-install-git-operations.js'
import { ServiceError } from '../../service-error.js'
import { storedSystemSkillPath } from './install-paths.js'
import { storage } from './records.js'
import { systemSkillOwner } from './resource-changes.js'

const invalid = () => new ServiceError('SKILL_SOURCE_INVALID', 422)

export function systemPinIdentity(pin: SystemSkillMetadata) {
  return pin.sourceType === 'repository'
    ? { source: 'repository' as const, skillKey: 'repo_' + pin.itemId }
    : { source: 'market' as const, skillKey: (pin.skillId ?? pin.pluginId)! }
}

// Journal the retired version in the same transaction that switches or removes it.
export async function enqueueSystemCleanup(tx: Transaction, actorUserId: string, skillCode: string, pin: SystemSkillMetadata) {
  if (!systemPackageMetadata(storage(tx).kind).safeParse(pin).success) throw invalid()
  return insertGitOperation(tx, {
    ownerUserId: actorUserId, scopeType: 'system', scopeId: systemSkillOwner, kind: 'cleanup', skillCode, ...systemPinIdentity(pin),
    sourceCommit: pin.commit, versionNumber: pin.version, releaseRequestId: null,
    oldPath: storedSystemSkillPath(pin, skillCode), targetPath: null, payload: { systemPin: pin },
  })
}

// Called under the catalog lock at claim and again immediately before each Git push.
// A recreated card can reuse the retired directory even with a different identity.
export async function systemCleanupPath(tx: Transaction, op: GitOperation) {
  const { kind } = storage(tx)
  const schema = systemPackageMetadata(kind)
  const parsed = schema.safeParse(op.payload.systemPin)
  const code = marketSkillCodeSchema.safeParse(op.skillCode)
  if (op.scopeType !== 'system' || op.scopeId !== systemSkillOwner
    || op.kind !== 'cleanup' || op.targetPath !== null || !parsed.success || !code.success) throw invalid()
  const pin = parsed.data
  const path = storedSystemSkillPath(pin, code.data)
  const { source, skillKey } = systemPinIdentity(pin)
  if (path !== op.oldPath || source !== op.source || skillKey !== op.skillKey
    || pin.version !== op.versionNumber || pin.commit !== op.sourceCommit) throw invalid()
  // Local-only plugin snapshots cannot authorize a deletion on the official branch.
  if (kind === 'plugin' && source === 'repository' && pin.installedRepository !== 'official') return
  const [row] = await tx.rows<{ installation_metadata: unknown }>(`SELECT installation_metadata
    FROM managed_package_installations WHERE package_kind='${kind}' AND scope_type='system' AND package_code=$1`, [code.data])
  if (row?.installation_metadata != null) {
    const metadata = row.installation_metadata
    // As in currentSlot, display-only rows have no active Git directory.
    if (typeof metadata === 'object' && !('revision' in metadata)) return path
    const current = schema.safeParse(metadata)
    if (!current.success) throw invalid()
    // A failed first copy from a mirror leaves the active pin local-only.
    if (kind === 'plugin' && current.data.sourceType === 'repository'
      && current.data.installedRepository !== 'official' && op.payload.expectedTree !== undefined) return path
    if (storedSystemSkillPath(current.data, code.data) === path) return
  }
  return path
}
