import { repositorySkillSourcesSchema, type RepositorySkillInstallation } from '@agent-server/protocol'
import { resolveMarketItemId } from '../../adapters/persistence/market-item-identity.js'
import type { Transaction } from '../../adapters/persistence/database.js'
import type { GitOperation } from '../../adapters/persistence/skill-install-git-operations.js'
import { ServiceError } from '../../service-error.js'
import { marketBranch, sharedDraftBranch } from './draft-branch.js'
import { managedSkillMarketPath, packageDraftPath } from './package-paths.js'
import { safeSkillSegment, type GitSkillFiles, type ManagedSkillGit } from './git-repository.js'
import { validateRepositorySkillEntry } from './validate-source.js'

export type InstallationMetadata = Pick<RepositorySkillInstallation, 'sourceCode' | 'sourceName' | 'title' | 'summary' | 'authorName'>
  & { contentHash: string }

export function operationMetadata(op: Pick<GitOperation, 'payload'>) {
  const data = op.payload.metadata as InstallationMetadata | undefined
  if (!data?.sourceCode) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  return data
}

export async function readExternalFiles(git: InstalledProjectionGit, sourceCode: string, code: string, commit: string) {
  const raw = await git.read('external/' + sourceCode, 'skills/' + safeSkillSegment(code), commit)
  const files = repositorySkillSourcesSchema.safeParse(raw)
  if (!files.success || files.data.commit !== commit) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  if (validateRepositorySkillEntry(files.data) !== code) throw new ServiceError('SKILL_INSTALL_CODE_CHANGED', 409)
  return files.data
}

export type InstalledProjectionGit = Pick<ManagedSkillGit, 'read' | 'ensureInstalled' | 'removeInstalled'>

export async function sourceStillPublished(tx: Transaction, op: GitOperation) {
  if (op.source === 'mine') {
    const owned = await tx.rows(`SELECT 1 FROM managed_skills WHERE id=CAST($1 AS BIGINT) AND skill_code=$3
      AND created_by_user_id=$2 AND archived_at IS NULL FOR SHARE`, [op.skillKey, op.ownerUserId, op.skillCode])
    return owned.length > 0
  }
  const itemId = op.source === 'repository' ? await resolveMarketItemId(tx, op.skillKey.slice(5)) : undefined
  if (op.source === 'repository' && !itemId) return false
  const target = op.source === 'market' ? 'i.skill_id=CAST($1 AS BIGINT) AND i.request_id=$3'
    : `i.id=CAST($1 AS BIGINT) AND i.source_type='repository' AND i.sync_managed AND i.source_code=$3
      AND (i.version_number > $4 OR (i.version_number=$4 AND i.market_commit=$5 AND i.content_hash=$6))`
  const args = op.source === 'market' ? [op.skillKey, op.skillCode, op.releaseRequestId]
    : [itemId, op.skillCode, operationMetadata(op).sourceCode, op.versionNumber, op.sourceCommit, operationMetadata(op).contentHash]
  const rows = await tx.rows(`SELECT i.id FROM market_items i JOIN market_sources s ON
    (s.source_code,s.kind,s.source_type) = (i.source_code,i.kind,i.source_type)
    WHERE ${target} AND i.skill_code=$2 AND i.kind='skill' AND i.status='published' AND s.enabled FOR SHARE`, args)
  return rows.length > 0
}

export async function readInstallFiles(tx: Transaction, op: GitOperation, git: InstalledProjectionGit): Promise<GitSkillFiles> {
  if (!op.sourceCommit) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  if (op.source === 'repository') {
    if (!op.skillCode) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
    return readExternalFiles(git, operationMetadata(op).sourceCode, op.skillCode, op.sourceCommit)
  }
  const market = op.source === 'market'
  const [skill] = await tx.rows<{ username: string; skill_code: string }>(`SELECT u.username, s.skill_code FROM managed_skills s
    JOIN users u ON u.user_id = s.created_by_user_id WHERE s.id=CAST($1 AS BIGINT)`, [op.skillKey])
  if (!skill || skill.skill_code !== op.skillCode) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  const path = market ? managedSkillMarketPath(skill.skill_code) : packageDraftPath('skill', skill.username, skill.skill_code)
  const files = await git.read(market ? marketBranch : sharedDraftBranch, path, op.sourceCommit)
  if (files.commit !== op.sourceCommit) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  return files
}
