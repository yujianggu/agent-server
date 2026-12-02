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

export async function writeLibraryItem(tx: Transaction, actor: Actor, resource: ResourceInput) {
  const [row] = await tx.rows<{ id: string }>(`
    INSERT INTO library_items (workspace_id,id,source_id,name,item_type,remote_key,source_url)
    VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (workspace_id,source_id,remote_key) DO UPDATE SET
      name = EXCLUDED.name, item_type = EXCLUDED.item_type, source_url = EXCLUDED.source_url,
      updated_at = CASE WHEN (library_items.name, library_items.item_type, library_items.source_url)
        IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.item_type, EXCLUDED.source_url)
        THEN clock_timestamp() ELSE library_items.updated_at END
    RETURNING id
  `, [actor.workspaceId, resource.id, resource.sourceId, resource.name, resource.type, resource.remoteKey ?? null, resource.sourceUrl ?? null])
  if (!row) throw new ServiceError('INTERNAL_ERROR', 500)
  let versionId: string | null = null
  if (resource.version) {
    const values = [actor.workspaceId, row.id, resource.version.revision]
    const inserted = await tx.rows<{ id: string }>(`
      INSERT INTO library_item_versions (workspace_id,item_id,revision,id,name,can_read)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id
    `, [...values, resource.version.id, resource.name, resource.version.canRead])
    const [version] = inserted.length ? inserted : await tx.rows<{ id: string }>(`
      SELECT id FROM library_item_versions WHERE workspace_id = $1 AND item_id = $2 AND revision = $3
    `, values)
    if (!version) throw new ServiceError('INTERNAL_ERROR', 500)
    versionId = version.id
  }
  await tx.rows(`
    UPDATE library_items SET version_id = $3, updated_at = clock_timestamp()
    WHERE workspace_id = $1 AND id = $2 AND version_id IS DISTINCT FROM $3
  `, [actor.workspaceId, row.id, versionId])
  return row.id
}

export async function saveLibraryItem(tx: Transaction, actor: Actor, itemId: string) {
  await tx.rows(`
    INSERT INTO library_item_saves (workspace_id,item_id,user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING
  `, [actor.workspaceId, itemId, actor.userId])
}
