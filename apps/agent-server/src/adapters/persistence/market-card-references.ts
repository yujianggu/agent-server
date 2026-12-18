import type { MarketItemStatus } from '@agent-server/protocol'
import { safeSkillSegment } from '../../modules/managed-skills/git-repository.js'
import { storage } from '../../modules/managed-skills/records.js'
import type { Transaction } from './database.js'
import type { GitOperationInput } from './skill-install-git-operations.js'

type Card = {
  id: number | string
  source_code: string
  skill_code: string | null
  plugin_code: string | null
  status: MarketItemStatus
  syncing?: number
}
type Pending = Pick<GitOperationInput, 'source' | 'kind' | 'payload'> & {
  package_key: string
  old_path: string | null
  target_path: string | null
}
type Action = 'edit' | 'delete'

// Replacement jobs can refer to another card only by path. Match the complete
// numeric ID or legacy UUID, never a prefix of another card's identifier.
function legacyPath(path: string, key: string) {
  const normalized = path.toLowerCase()
  if (normalized.endsWith('/' + key)) return true
  const repo = normalized.indexOf('/repo-')
  if (repo < 0) return false
  const directory = normalized.indexOf('/', repo + '/repo-'.length)
  return directory >= 0 && normalized.includes('--' + key.slice('repo_'.length) + '/sha-', directory + 1)
}

function hasPendingWork(operations: Pending[], keys: string[], reference: string | null, action: Action) {
  return operations.some(op => {
    if (op.source === 'repository' && keys.includes(op.package_key)
      && (action === 'delete' || op.kind === 'install' || (op.kind === 'cleanup' && op.payload.verifyTarget === true))) return true
    if (keys.includes(String(op.payload.oldSkillKey))) return true
    return [op.old_path, op.target_path].some(path => {
      if (!path) return false
      if (reference && path.slice(path.indexOf('/')).startsWith(reference)) return true
      return action === 'delete' && keys.some(key => legacyPath(path, key))
    })
  })
}

// The admin page reads these once for the selected IDs. Writes repeat the same
// checks after acquiring the installation catalog and card locks.
export async function cardReferences(tx: Transaction, cards: Card[], action: Action) {
  const { marketCode, kind } = storage(tx)
  const ids = cards.map(card => String(card.id))
  const placeholders = ids.map((_, index) => `CAST($${index + 1} AS BIGINT)`).join(', ')
  // System installations pin the item in their metadata, independently of user/project rows.
  const key = tx.engine === 'postgres' ? 'itemId' : '$.itemId'
  const systemPins = `
    UNION ALL
    SELECT CAST(installation_metadata ->> '${key}' AS ${tx.engine === 'mysql' ? 'SIGNED' : 'BIGINT'}) AS repository_item_id
    FROM managed_package_installations
    WHERE package_kind = '${kind}' AND scope_type = 'system' AND installation_metadata IS NOT NULL`
  const counts = await tx.rows<{ repository_item_id: number | string; total: number | string }>(
    `SELECT repository_item_id, COUNT(*) AS total FROM (
       SELECT repository_item_id FROM managed_package_installations WHERE package_kind = '${kind}' ${systemPins}
     ) AS pins WHERE repository_item_id IN (${placeholders}) GROUP BY repository_item_id`, ids)
  const installed = new Map(counts.map(row => [String(row.repository_item_id), Number(row.total)]))
  function restriction(card: Card) {
    if (action === 'delete' && card.status === 'published') return 'published' as const
    if (action === 'delete' && Number(card.syncing)) return 'sync' as const
    return installed.has(String(card.id)) ? 'installed' as const : null
  }
  const pending = cards.some(card => !restriction(card)) ? await tx.rows<Pending>(
    `SELECT source, kind, package_key, old_path, target_path, payload FROM package_install_git_operations
      WHERE package_kind = '${kind}' AND status = 'pending'`) : []
  const aliases = pending.length ? await tx.rows<{ item_id: number | string; legacy_id: string }>(
    `SELECT item_id, legacy_id FROM market_item_legacy_ids WHERE item_id IN (${placeholders})`, ids) : []
  const legacy = new Map(aliases.map(row => [String(row.item_id), row.legacy_id]))
  return (card: Card) => {
    const id = String(card.id)
    const installationCount = installed.get(id) ?? 0
    const blocker = restriction(card)
    if (blocker || !pending.length) return { installationCount, blocker }
    const alias = legacy.get(id)
    const keys = alias ? ['repo_' + alias, 'repo_' + id] : ['repo_' + id]
    const reference = card[marketCode] && '/' + card.source_code + '/' + safeSkillSegment(card[marketCode]) + '/v'
    return { installationCount, blocker: hasPendingWork(pending, keys, reference, action) ? 'pending' as const : null }
  }
}
