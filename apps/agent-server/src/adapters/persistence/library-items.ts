import type { LibraryItemType } from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import type { Transaction } from './database.js'
import { insertWithIdentity, type IdentityRow } from './generated-identity.js'

type ResourceInput = {
  sourceId: string
  name: string
  type: LibraryItemType
  remoteKey?: string
  sourceUrl?: string
  version: { blobKey?: string; revision: string; canRead: boolean } | null
}

async function upsertResource(tx: Transaction, resource: ResourceInput) {
  const insert = `INSERT INTO library_items (source_id, name, item_type, remote_key, source_url)
    VALUES (CAST($1 AS BIGINT), $2, $3, $4, $5)`
  const values = [resource.sourceId, resource.name, resource.type, resource.remoteKey ?? null, resource.sourceUrl ?? null]
  if (resource.remoteKey === undefined) {
    const id = await insertWithIdentity(tx, insert, values)
    if (!id) throw new ServiceError('INTERNAL_ERROR', 500)
    return { id, versionId: null }
  }
  // Upsert takes an exclusive lock on the existing remote item immediately.
  // Ignoring a duplicate and then upgrading the lock can deadlock on InnoDB.
  await tx.rows(`${insert}
    ON CONFLICT (source_id,remote_key) DO UPDATE SET
      name = EXCLUDED.name, item_type = EXCLUDED.item_type, source_url = EXCLUDED.source_url
  `, values)
  const [row] = await tx.rows<IdentityRow & { version_id: string | number | null }>(`
    SELECT id, version_id FROM library_items WHERE source_id = CAST($1 AS BIGINT) AND remote_key = $2
  `, [resource.sourceId, resource.remoteKey])
  if (!row) throw new ServiceError('INTERNAL_ERROR', 500)
  return { id: String(row.id), versionId: row.version_id === null ? null : String(row.version_id) }
}

async function resolveVersion(tx: Transaction, itemId: string, resource: ResourceInput) {
  if (!resource.version) return null
  const values = [itemId, resource.version.revision]
  const inserted = await insertWithIdentity(tx, `
    INSERT INTO library_item_versions (item_id, revision, blob_key, name, can_read)
    VALUES (CAST($1 AS BIGINT), $2, $3, $4, $5) ON CONFLICT (item_id, revision) DO NOTHING
  `, [...values, resource.version.blobKey ?? null, resource.name, resource.version.canRead])
  if (inserted) return inserted
  const [existing] = await tx.rows<IdentityRow>(`
    SELECT id FROM library_item_versions WHERE item_id = CAST($1 AS BIGINT) AND revision = $2
  `, values)
  if (!existing) throw new ServiceError('INTERNAL_ERROR', 500)
  return String(existing.id)
}

export async function writeLibraryItem(tx: Transaction, resource: ResourceInput) {
  const row = await upsertResource(tx, resource)
  const versionId = await resolveVersion(tx, row.id, resource)
  if (row.versionId !== versionId) {
    await tx.rows(`
      UPDATE library_items SET version_id = CAST($2 AS BIGINT) WHERE id = CAST($1 AS BIGINT)
    `, [row.id, versionId])
  }
  return row.id
}

export async function saveLibraryItem(tx: Transaction, actor: Actor, itemId: string) {
  await tx.rows(`
    INSERT INTO library_item_saves (item_id,user_id) VALUES (CAST($1 AS BIGINT), $2) ON CONFLICT DO NOTHING
  `, [itemId, actor.userId])
}
