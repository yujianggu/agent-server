import type { LibraryItemType } from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import type { Transaction } from './database.js'

type ResourceInput = {
  id: string
  sourceId: string
  name: string
  type: LibraryItemType
  remoteKey?: string
  sourceUrl?: string
  version: { id: string; revision: string; canRead: boolean } | null
}

async function upsertResource(tx: Transaction, workspaceId: string, resource: ResourceInput) {
  // Upsert takes an exclusive lock on the existing remote item immediately.
  // Ignoring a duplicate and then upgrading the lock can deadlock on InnoDB.
  await tx.rows(`
    INSERT INTO library_items (workspace_id,item_id,source_id,name,item_type,remote_key,source_url)
    VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (workspace_id,source_id,remote_key) DO UPDATE SET
      name = EXCLUDED.name, item_type = EXCLUDED.item_type, source_url = EXCLUDED.source_url
  `, [workspaceId, resource.id, resource.sourceId, resource.name, resource.type, resource.remoteKey ?? null, resource.sourceUrl ?? null])
  if (resource.remoteKey === undefined) return { item_id: resource.id, version_id: null }
  const [row] = await tx.rows<{ item_id: string; version_id: string | null }>(`
    SELECT item_id, version_id FROM library_items WHERE workspace_id = $1 AND source_id = $2 AND remote_key = $3
  `, [workspaceId, resource.sourceId, resource.remoteKey])
  if (!row) throw new ServiceError('INTERNAL_ERROR', 500)
  return row
}

async function resolveVersion(tx: Transaction, workspaceId: string, itemId: string, resource: ResourceInput) {
  if (!resource.version) return null
  const values = [workspaceId, itemId, resource.version.revision]
  const inserted = await tx.run(`
    INSERT INTO library_item_versions (workspace_id,item_id,revision,version_id,name,can_read)
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING
  `, [...values, resource.version.id, resource.name, resource.version.canRead])
  if (inserted) return resource.version.id
  const [existing] = await tx.rows<{ version_id: string }>(`
    SELECT version_id FROM library_item_versions WHERE workspace_id = $1 AND item_id = $2 AND revision = $3
  `, values)
  if (!existing) throw new ServiceError('INTERNAL_ERROR', 500)
  return existing.version_id
}

export async function writeLibraryItem(tx: Transaction, actor: Actor, resource: ResourceInput) {
  const row = await upsertResource(tx, actor.workspaceId, resource)
  const versionId = await resolveVersion(tx, actor.workspaceId, row.item_id, resource)
  if (row.version_id !== versionId) {
    await tx.rows(`
      UPDATE library_items SET version_id = $3 WHERE workspace_id = $1 AND item_id = $2
    `, [actor.workspaceId, row.item_id, versionId])
  }
  return row.item_id
}

export async function saveLibraryItem(tx: Transaction, actor: Actor, itemId: string) {
  await tx.rows(`
    INSERT INTO library_item_saves (workspace_id,item_id,user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING
  `, [actor.workspaceId, itemId, actor.userId])
}
