import { repositorySkillSourcesSchema } from '@agent-server/protocol'
import { resolveMarketItemId } from '../../adapters/persistence/market-item-identity.js'
import type { Transaction } from '../../adapters/persistence/database.js'
import type { GitOperation } from '../../adapters/persistence/skill-install-git-operations.js'
import { ServiceError } from '../../service-error.js'
import { marketBranch, sharedDraftBranch } from './draft-branch.js'
import { managedSkillMarketPath, packageDraftPath } from './package-paths.js'
import type { GitSkillFiles, ManagedSkillGit } from './git-repository.js'

export type InstalledProjectionGit = Pick<ManagedSkillGit, 'read' | 'ensureInstalled' | 'removeInstalled'>

export async function sourceStillPublished(tx: Transaction, op: GitOperation) {
  if (op.source === 'mine') {
    const owned = await tx.rows(`SELECT 1 FROM managed_skills WHERE skill_id=$1
      AND created_by_user_id=$2 AND archived_at IS NULL FOR SHARE`, [op.skillKey, op.ownerUserId])
    return owned.length > 0
  }
  const itemId = op.source === 'repository' ? await resolveMarketItemId(tx, op.skillKey.slice(5)) : undefined
  if (op.source === 'repository' && !itemId) return false
  const target = op.source === 'market' ? 'i.skill_id=$1 AND i.request_id=$2'
    : "i.id=CAST($1 AS BIGINT) AND i.source_type='repository'"
  const args = op.source === 'market' ? [op.skillKey, op.releaseRequestId] : [itemId]
  const rows = await tx.rows(`SELECT i.id FROM market_items i JOIN market_sources s ON
    (s.source_code,s.kind,s.source_type) = (i.source_code,i.kind,i.source_type)
    WHERE ${target} AND i.kind='skill' AND i.status='published' AND s.enabled FOR SHARE`, args)
  return rows.length > 0
}

export async function readInstallFiles(tx: Transaction, op: GitOperation, git: InstalledProjectionGit): Promise<GitSkillFiles> {
  if (!op.sourceCommit) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  if (op.source === 'repository') {
    const itemId = await resolveMarketItemId(tx, op.skillKey.slice(5))
    if (!itemId) throw new ServiceError('MARKET_ITEM_CHANGED', 409)
    const [snapshot] = await tx.rows<{ sources: unknown }>(`SELECT sources FROM repository_skill_snapshots
      WHERE item_id=CAST($1 AS BIGINT) AND commit_sha=$2 FOR SHARE`, [itemId, op.sourceCommit])
    if (snapshot === undefined) throw new ServiceError('MARKET_ITEM_CHANGED', 409)
    const files = repositorySkillSourcesSchema.safeParse(snapshot.sources)
    if (!files.success || files.data.commit !== op.sourceCommit) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
    return files.data
  }
  const market = op.source === 'market'
  let path: string
  if (market) {
    path = managedSkillMarketPath(op.skillKey)
  } else {
    const [author] = await tx.rows<{ username: string }>(`SELECT u.username FROM managed_skills s
      JOIN users u ON u.user_id = s.created_by_user_id WHERE s.skill_id=$1`, [op.skillKey])
    if (!author) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
    path = packageDraftPath('skill', author.username, op.skillKey)
  }
  const files = await git.read(market ? marketBranch : sharedDraftBranch, path, op.sourceCommit)
  if (files.commit !== op.sourceCommit) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  return files
}
