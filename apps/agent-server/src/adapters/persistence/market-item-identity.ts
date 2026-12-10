import { idSchema, marketItemIdSchema } from '@agent-server/protocol'
import type { Transaction } from './database.js'
import { StoreError } from './model.js'

export async function resolveMarketItemId(tx: Transaction, workspaceId: string, reference: string): Promise<string | undefined> {
  if (marketItemIdSchema.safeParse(reference).success) return reference
  if (!idSchema.safeParse(reference).success) return undefined
  const [row] = await tx.rows<{ item_id: number | string }>(
    'SELECT item_id FROM market_item_legacy_ids WHERE workspace_id = $1 AND legacy_id = $2',
    [workspaceId, reference.toLowerCase()])
  return row && String(row.item_id)
}

export async function requireMarketItemId(tx: Transaction, workspaceId: string, reference: string): Promise<string> {
  const id = await resolveMarketItemId(tx, workspaceId, reference)
  if (!id) throw new StoreError('NOT_FOUND', 404)
  return id
}

/** Keep the Git path and queue key for cards that already used a UUID in v65. */
export async function repositorySkillKey(tx: Transaction, workspaceId: string, itemId: string): Promise<string> {
  const [row] = await tx.rows<{ legacy_id: string }>(
    'SELECT legacy_id FROM market_item_legacy_ids WHERE workspace_id = $1 AND item_id = CAST($2 AS BIGINT)',
    [workspaceId, itemId])
  return 'repo_' + (row?.legacy_id ?? itemId)
}
