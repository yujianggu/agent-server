import { managedSkillVersionNumberSchema, marketSkillCodeSchema, marketSourceCodeSchema, type SystemSkillMetadata } from '@agent-server/protocol'
import { storage } from './records.js'
import type { Transaction } from '../../adapters/persistence/database.js'
import { insertGitOperation, type GitOperation } from '../../adapters/persistence/skill-install-git-operations.js'
import { ServiceError } from '../../service-error.js'
import { normalizeUsername } from '../auth/username.js'
import { safeSkillSegment, installedSkillPath, legacyInstalledSkillPath, previousInstalledSkillPath, usernameInstalledSkillPath } from './git-repository.js'
import { operationMetadata } from './install-source.js'
import { pathPart } from './git-path-part.js'
import type { EffectiveRow, InstallLocation, InstallPin } from './install-state.js'

const invalid = () => new ServiceError('SKILL_SOURCE_INVALID', 422)

// The reserved first segment is never a valid account username.
export function systemSkillPath(sourceCode: string, skillCode: string, version: number) {
  if (!marketSourceCodeSchema.safeParse(sourceCode).success || !marketSkillCodeSchema.safeParse(skillCode).success
    || !managedSkillVersionNumberSchema.safeParse(version).success) throw invalid()
  return `_system/${sourceCode}/${safeSkillSegment(skillCode)}/v${version}`
}

// Only validated metadata can select the legacy numeric layout. Never guess from the checkout.
export function storedSystemSkillPath(pin: SystemSkillMetadata, skillCode: string) {
  return pin.pathLayout === 'source' ? systemSkillPath(pin.sourceCode, skillCode, pin.version)
    : `_system/${pin.itemId}/${safeSkillSegment(skillCode)}/v${pin.version}`
}

async function installationUsername(tx: Transaction, ownerUserId: string) {
  const [user] = await tx.rows<{ username: string }>('SELECT username FROM users WHERE user_id=$1', [ownerUserId])
  if (!user?.username || normalizeUsername(user.username) !== user.username) throw invalid()
  return user.username
}

async function sourceDirectory(tx: Transaction, pin: InstallPin) {
  if (pin.source === 'mine') return 'mine'
  if (pin.source === 'repository') {
    if (!pin.metadata?.sourceCode || pin.metadata.sourceCode === 'mine') throw invalid()
    return pin.metadata.sourceCode
  }
  const [source] = await tx.rows<{ source_code: string }>(
    `SELECT source_code FROM market_sources WHERE kind='${storage(tx).kind}' AND source_type='official'`)
  if (!source || source.source_code === 'mine') throw invalid()
  return source.source_code
}

async function installPaths(tx: Transaction, location: InstallLocation, pin: InstallPin, code: string) {
  const username = await installationUsername(tx, location.ownerUserId)
  const source = await sourceDirectory(tx, pin)
  const version = 'v' + pin.version
  const previousVersion = pin.source === 'repository' ? pin.commit : version
  const previousSource = pin.source === 'repository' ? 'repo-' + source : pin.source === 'mine' ? 'mine' : 'official'
  return {
    target: installedSkillPath(username, location.skillKey, version, source, code),
    legacy: [legacyInstalledSkillPath(location.ownerUserId, location.skillKey, previousVersion),
      usernameInstalledSkillPath(username, location.skillKey, previousVersion),
      previousInstalledSkillPath(username, location.skillKey, previousVersion, previousSource, code)],
  }
}

export async function pinPath(tx: Transaction, location: InstallLocation, pin: InstallPin, code: string) {
  return (await installPaths(tx, location, pin, code)).target
}

// A personal install and several projects can share a tree but migrate in different transactions.
// Only a matching completed install proves that a scope still uses a legacy path.
export async function storedPath(tx: Transaction, location: InstallLocation, row: EffectiveRow) {
  const pin = { source: row.source, version: row.version_number, commit: row.source_commit, metadata: row.installation_metadata }
  const { target, legacy } = await installPaths(tx, location, pin, row.package_code)
  const [completed] = await tx.rows<{ target_path: string }>(`SELECT target_path FROM package_install_git_operations
    WHERE package_kind='${storage(tx).kind}' AND scope_type=$1 AND scope_id=$2 AND package_key=$3 AND owner_user_id=$4
      AND source_commit=$5 AND source=$6 AND kind='install' AND status='complete' ORDER BY id DESC LIMIT 1`,
  [location.projectId ? 'project' : 'user', location.projectId ?? location.ownerUserId,
    location.skillKey, location.ownerUserId, pin.commit, pin.source])
  return completed && legacy.includes(completed.target_path) ? completed.target_path : target
}

// Commit redirection before any remote write. A cancelled retry must know the path to verify
// even if the transaction that activates the installation subsequently rolls back.
export async function resumeInstallPath(tx: Transaction, op: GitOperation) {
  if (!op.sourceCommit || !op.targetPath || !op.skillCode) throw invalid()
  const pin = { source: op.source, version: op.versionNumber, commit: op.sourceCommit,
    metadata: op.source === 'repository' ? operationMetadata(op) : null }
  const { target, legacy } = await installPaths(tx, op, pin, op.skillCode)
  if (target === op.targetPath) return
  if (!legacy.includes(op.targetPath)) throw invalid()
  await tx.run(`UPDATE package_install_git_operations SET target_path=$2
    WHERE package_kind='${storage(tx).kind}' AND id=CAST($1 AS BIGINT) AND status='pending' AND kind='install'`, [op.id, target])
  await insertGitOperation(tx, { ...op, kind: 'cleanup', oldPath: op.targetPath, targetPath: null,
    payload: { ...op.payload, verify: true, verifyTarget: true } })
}

export async function ownsCleanupPath(tx: Transaction, owner: string, path: string) {
  const parts = path.split('/')
  const username = await installationUsername(tx, owner)
  if (parts.length === 4) return parts[0] === username
  if (parts.length !== 5 || parts[0] !== 'users') return false
  const segment = parts[1]
  if (segment !== username) {
    if (segment !== pathPart(owner)) return false
    // Never let a legacy ID delete a different account's username directory.
    const [claimed] = await tx.rows('SELECT 1 FROM users WHERE username=$1', [segment])
    if (claimed) return false
  }
  const [installed] = await tx.rows(`SELECT 1 FROM package_install_git_operations
    WHERE package_kind='${storage(tx).kind}' AND owner_user_id=$1 AND target_path=$2 AND kind='install' AND status='complete' LIMIT 1`, [owner, path])
  return !!installed
}
