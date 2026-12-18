import { createHash, randomUUID } from 'node:crypto'
import { systemPackageMetadata, type SystemSkillMetadata } from '@agent-server/protocol'
import type { Transaction } from '../../adapters/persistence/database.js'
import { finishGitOperation, getGitOperation, insertGitOperation, ownsPathLease, releasePath, renewPath,
  reservePath, validPathLease, type GitOperation } from '../../adapters/persistence/skill-install-git-operations.js'
import { ServiceError } from '../../service-error.js'
import { ManagedSkillGit } from './git-repository.js'
import { storedSystemSkillPath } from './install-paths.js'
import type { InstalledProjectionGit } from './install-source.js'
import { storage } from './records.js'
import { systemResourceOwner } from './resource-changes.js'
import { systemPinIdentity } from './system-install-cleanup.js'

type Write = { id: string; token: string }
const changed = () => new ServiceError('MARKET_INSTALLATION_CHANGED', 409)
const treeId = /^[a-f0-9]{40}$/
const binding = (git: InstalledProjectionGit) => git instanceof ManagedSkillGit
  ? createHash('sha256').update(git.remote).digest('hex') : null

// The caller holds the installation catalog lock. Never allow an ordinary
// user intent to supersede a system writer, or two writers to own the same slot.
export async function beginSystemWrite(tx: Transaction, ownerUserId: string, skillCode: string,
  pin: SystemSkillMetadata, git: InstalledProjectionGit): Promise<Write> {
  const kind = storage(tx).kind
  const path = storedSystemSkillPath(systemPackageMetadata(kind).parse(pin), skillCode)
  const identity = systemPinIdentity(pin)
  const [busy] = await tx.rows(`SELECT id FROM package_install_git_operations
    WHERE package_kind='${kind}' AND scope_type='system' AND status='pending'
      AND ((kind='install' AND (package_code=$1 OR package_key=$3)) OR old_path=$2) LIMIT 1`, [skillCode, path, identity.skillKey])
  if (busy) throw new ServiceError('SYSTEM_SKILL_CLEANUP_PENDING', 409)
  const id = await insertGitOperation(tx, {
    ownerUserId, scopeType: 'system', scopeId: systemResourceOwner, kind: 'install', skillCode, ...identity,
    sourceCommit: pin.commit, versionNumber: pin.version, releaseRequestId: null, oldPath: null, targetPath: path,
    payload: { systemPin: pin, repositoryHash: binding(git) },
  })
  const token = randomUUID()
  const op = await getGitOperation(tx, id)
  if (!op || !await reservePath(tx, op, path, token)) throw changed()
  return { id, token }
}

async function owned(tx: Transaction, write: Write) {
  const op = await getGitOperation(tx, write.id)
  if (!op || op.scopeType !== 'system' || op.kind !== 'install' || op.status !== 'pending'
    || !validPathLease(op, write.token)) throw changed()
  return op
}

// Called immediately before each conditional Git push, including retries.
export async function markSystemPush(tx: Transaction, write: Write, tree?: string) {
  const op = await owned(tx, write)
  if (op.payload.repositoryHash !== null && (!tree || !treeId.test(tree))) throw changed()
  await renewPath(tx, { ...op, payload: { ...op.payload, expectedTree: tree } }, write.token)
}

export async function finishSystemWrite(tx: Transaction, write: Write) {
  await releasePath(tx, await owned(tx, write))
  await finishGitOperation(tx, write.id)
}

// The original request alone can authorize activation. Recovery can only
// retire an abandoned intent, even after credentials or permissions change.
export async function retireSystemWrite(tx: Transaction, id: string, token?: string, returned = false) {
  const op = await getGitOperation(tx, id)
  if (!op || op.scopeType !== 'system' || op.kind !== 'install' || op.status !== 'pending') return false
  if (token ? !ownsPathLease(op, token) : validPathLease(op)) throw changed()
  await releasePath(tx, op)
  const attempted = op.payload.expectedTree !== undefined || (returned && op.payload.repositoryHash === null)
  const transition = attempted ? "kind='cleanup', old_path=target_path, target_path=NULL" : "status='superseded'"
  await tx.run(`UPDATE package_install_git_operations SET ${transition}
    WHERE package_kind='${storage(tx).kind}' AND scope_type='system' AND id=CAST($1 AS BIGINT)`, [id])
  return attempted
}

export function compensationTree(op: GitOperation, git: InstalledProjectionGit) {
  const { repositoryHash, expectedTree } = op.payload
  if (repositoryHash === undefined && expectedTree === undefined) return
  if (repositoryHash !== binding(git)) throw changed()
  if (repositoryHash === null && expectedTree === undefined) return
  if (typeof expectedTree !== 'string' || !treeId.test(expectedTree)) throw changed()
  return expectedTree
}
