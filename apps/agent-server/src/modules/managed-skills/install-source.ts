import { validateManagedPlugin } from '../managed-plugins/validate-source.js'
import { managedPluginMarketPath, storage } from './records.js'
import { repositorySkillSourcesSchema, type RepositorySkillInstallation } from '@agent-server/protocol'
import { resolveMarketItemId } from '../../adapters/persistence/market-item-identity.js'
import type { Transaction } from '../../adapters/persistence/database.js'
import type { GitOperation } from '../../adapters/persistence/skill-install-git-operations.js'
import { ServiceError } from '../../service-error.js'
import { marketBranch, sharedDraftBranch } from './draft-branch.js'
import { managedSkillMarketPath, packageDraftPath } from './package-paths.js'
import { safeSkillSegment, type GitSkillFiles, type ManagedSkillGit } from './git-repository.js'
import { sourceHash } from './skill-source-digest.js'
import { validateRepositorySkillEntry } from './validate-source.js'

export type InstallationMetadata = Pick<RepositorySkillInstallation, 'sourceCode' | 'sourceName' | 'title' | 'summary' | 'authorName'>
  & { contentHash: string; packageVersion?: string; packageDigest?: string; pluginSkills?: { id: string; path: string }[] }

export function operationMetadata(op: Pick<GitOperation, 'payload'>) {
  const data = op.payload.metadata as InstallationMetadata | undefined
  if (!data?.sourceCode) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  return data
}

export type InstallSnapshot = {
  files: GitSkillFiles
  plugin?: Pick<ReturnType<typeof validateManagedPlugin>, 'packageVersion' | 'packageDigest' | 'pluginSkills'>
}

// Only mark failures raised by the package validator for a pinned snapshot.
// A missing commit, unreadable mirror or mismatched hash may be recoverable.
export class IncompatiblePlugin extends ServiceError {}

function checkPlugin(code: string, files: GitSkillFiles, ready: boolean) {
  try { return validateManagedPlugin(code, files, ready) }
  catch (error) {
    if (error instanceof ServiceError && error.status === 422) {
      throw new IncompatiblePlugin(error.code, error.status, error.activeTurnId, error.details)
    }
    throw error
  }
}

export async function readExternalPackage(git: InstalledProjectionGit, sourceCode: string, code: string, commit: string,
  kind: 'skill' | 'plugin' = 'skill', ready = false, expected?: InstallationMetadata) {
  const raw = await git.read('external/' + sourceCode, `${kind}s/` + safeSkillSegment(code), commit)
  const files = repositorySkillSourcesSchema.safeParse(raw)
  if (!files.success || files.data.commit !== commit) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  if (kind === 'skill' && validateRepositorySkillEntry(files.data) !== code) throw new ServiceError('SKILL_INSTALL_CODE_CHANGED', 409)
  if (expected && sourceHash(files.data) !== expected.contentHash) {
    throw new ServiceError(kind === 'plugin' ? 'PLUGIN_SOURCE_INVALID' : 'SKILL_SOURCE_INVALID', 422)
  }
  if (kind === 'plugin') {
    const { packageVersion, packageDigest, pluginSkills } = checkPlugin(code, files.data, ready)
    if (expected?.packageDigest !== undefined && expected.packageDigest !== packageDigest) {
      throw new ServiceError('PLUGIN_SOURCE_INVALID', 422)
    }
    return { files: files.data, plugin: { packageVersion, packageDigest, pluginSkills } }
  }
  return { files: files.data }
}

export async function readExternalFiles(git: InstalledProjectionGit, sourceCode: string, code: string, commit: string,
  kind: 'skill' | 'plugin' = 'skill', ready = false, expected?: InstallationMetadata) {
  return (await readExternalPackage(git, sourceCode, code, commit, kind, ready, expected)).files
}

export type InstalledProjectionGit = Pick<ManagedSkillGit, 'read' | 'ensureInstalled' | 'removeInstalled'>

export async function sourceStillPublished(tx: Transaction, op: GitOperation) {
  const { kind, marketId, marketCode } = storage(tx)
  if (op.source === 'mine') {
    const owned = await tx.rows(`SELECT 1 FROM managed_packages
      WHERE package_kind='${kind}' AND id=CAST($1 AS BIGINT) AND package_code=$3
        AND created_by_user_id=$2 AND archived_at IS NULL FOR SHARE`, [op.skillKey, op.ownerUserId, op.skillCode])
    return owned.length > 0
  }
  const itemId = op.source === 'repository' ? await resolveMarketItemId(tx, op.skillKey.slice(5)) : undefined
  if (op.source === 'repository' && !itemId) return false
  const target = op.source === 'market' ? `i.${marketId}=CAST($1 AS BIGINT) AND i.request_id=$3`
    : `i.id=CAST($1 AS BIGINT) AND i.source_type='repository' AND i.sync_managed AND i.source_code=$3
      AND (i.version_number > $4 OR (i.version_number=$4 AND i.market_commit=$5 AND i.content_hash=$6))`
  const args = op.source === 'market' ? [op.skillKey, op.skillCode, op.releaseRequestId]
    : [itemId, op.skillCode, operationMetadata(op).sourceCode, op.versionNumber, op.sourceCommit, operationMetadata(op).contentHash]
  const rows = await tx.rows(`SELECT i.id FROM market_items i JOIN market_sources s ON
    (s.source_code,s.kind,s.source_type) = (i.source_code,i.kind,i.source_type)
    WHERE ${target} AND i.${marketCode}=$2 AND i.kind='${kind}' AND i.status='published' AND s.enabled FOR SHARE`, args)
  return rows.length > 0
}

// Capture only the immutable inputs to the Git read. No transaction object escapes to the I/O stage.
export async function planInstallRead(tx: Transaction, op: GitOperation, git: InstalledProjectionGit): Promise<() => Promise<InstallSnapshot>> {
  const { sourceCommit: commit, skillCode: code } = op
  if (!commit || !code) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  const { kind } = storage(tx)
  if (op.source === 'repository') {
    const metadata = operationMetadata(op)
    return () => readExternalPackage(git, metadata.sourceCode, code, commit, kind, true, metadata)
  }
  const market = op.source === 'market'
  const [work] = await tx.rows<{ username: string; package_code: string }>(`SELECT u.username, s.package_code FROM managed_packages s
    JOIN users u ON u.user_id = s.created_by_user_id WHERE s.package_kind='${kind}' AND s.id=CAST($1 AS BIGINT)`, [op.skillKey])
  if (!work || work.package_code !== code) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  const path = market ? (kind === 'plugin' ? managedPluginMarketPath : managedSkillMarketPath)(code)
    : packageDraftPath(kind, work.username, code)
  const [version] = kind === 'plugin' ? await tx.rows<{ package_digest: string; package_version: string }>(
    `SELECT package_digest, package_version FROM managed_package_versions
      WHERE package_kind='plugin' AND package_id=CAST($1 AS BIGINT) AND version_number=$2`, [op.skillKey, op.versionNumber]) : []
  return async () => {
    const files = await git.read(market ? marketBranch : sharedDraftBranch, path, commit)
    if (files.commit !== commit) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
    if (kind === 'plugin') {
      const { packageDigest, packageVersion } = checkPlugin(code, files, true)
      if (!version || version.package_digest !== packageDigest || version.package_version !== packageVersion) {
        throw new ServiceError('PLUGIN_SOURCE_INVALID', 422)
      }
    }
    return { files }
  }
}
