import type { LibraryItem, LibraryItemType, LibrarySourceKind, LibraryView } from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import type { Transaction } from './database.js'
import { authorizeSpace } from './library-access.js'
import { spaceSource } from './library-spaces.js'
import { checkAccess } from './model.js'

export type CatalogQuery = {
  view: LibraryView
  sourceId?: string
  spaceId?: string
  q?: string
  type?: LibraryItemType
  cursor?: string
  limit?: number
}

export type CatalogRow = {
  id: string
  source_id: string
  kind: LibrarySourceKind
  remote_key: string | null
  name: string
  item_type: LibraryItemType
  source_url: string | null
  updated_at: Date
  version_id: string | null
  can_read: boolean | null
  saved: boolean
  space_ids: string[]
}

export type CatalogVersion = { id: string; item_id: string; revision: string; name: string; can_read: boolean }
export type CatalogPageRow = CatalogRow & { sort_at: Date }
export type CursorPosition = { time: string; id: string }

function secureSourceUrl(raw: string | null) {
  if (!raw) return
  try {
    const url = new URL(raw)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href
  } catch {
    return
  }
}

export function catalogItem(row: CatalogRow): LibraryItem {
  const sourceUrl = secureSourceUrl(row.source_url)
  return {
    id: row.id, sourceId: row.source_id, name: row.name, type: row.item_type,
    updatedAt: row.updated_at.toISOString(), versionId: row.version_id, spaceIds: row.space_ids,
    canPreview: Boolean(row.can_read), canUseInChat: Boolean(row.can_read),
    ...(sourceUrl ? { sourceUrl } : {}),
  }
}

const catalogFields = `
  i.*, s.kind, v.can_read, save.item_id IS NOT NULL AS saved, placements.space_ids
`
const catalogTables = `
  FROM library_items i
  JOIN library_sources s ON (s.workspace_id, s.id) = (i.workspace_id, i.source_id)
  LEFT JOIN library_item_versions v ON (v.workspace_id, v.id) = (i.workspace_id, i.version_id)
  LEFT JOIN library_item_saves save ON (save.workspace_id, save.item_id) = (i.workspace_id, i.id) AND save.user_id = $2
  CROSS JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(l.space_id ORDER BY l.space_id), '[]'::jsonb) AS space_ids
    FROM library_space_items l
    JOIN library_spaces p ON (p.workspace_id, p.id) = (l.workspace_id, l.space_id)
    JOIN library_space_memberships m ON (m.workspace_id, m.space_id) = (p.workspace_id, p.id)
    WHERE l.workspace_id = i.workspace_id AND l.item_id = i.id
      AND p.archived_at IS NULL AND m.user_id = $2 AND m.active
  ) placements
`
const visibleItem = '(save.item_id IS NOT NULL OR jsonb_array_length(placements.space_ids) > 0)'

export async function readCatalogPage(
  tx: Transaction, actor: Actor, query: CatalogQuery, cursor: CursorPosition | undefined, limit: number,
) {
  await checkAccess(tx, actor, null)
  if (query.spaceId) await authorizeSpace(tx, actor, query.spaceId)
  const sort = query.view === 'recent' ? 'recent.used_at' : 'i.updated_at'
  return tx.rows<CatalogPageRow>(`
    SELECT ${catalogFields}, ${sort} AS sort_at ${catalogTables}
    LEFT JOIN library_item_recents recent ON (recent.workspace_id, recent.item_id) = (i.workspace_id, i.id) AND recent.user_id = $2
    WHERE i.workspace_id = $1 AND ${visibleItem}
      AND ($3::uuid IS NULL OR i.source_id = $3)
      AND ($4::text IS NULL OR placements.space_ids ? $4)
      AND ($5::text IS NULL OR i.item_type = $5)
      AND ($6::text IS NULL OR strpos(lower(i.name), lower($6)) > 0)
      AND ($7::text <> 'mine' OR save.item_id IS NOT NULL)
      AND ($7 <> 'recent' OR recent.used_at IS NOT NULL)
      AND ($8::timestamptz IS NULL OR (${sort}, i.id) < ($8::timestamptz, $9::uuid))
    ORDER BY ${sort} DESC, i.id DESC LIMIT $10
  `, [actor.workspaceId, actor.userId, query.sourceId ?? null, query.spaceId ?? null, query.type ?? null,
    query.q ?? null, query.view, cursor?.time ?? null, cursor?.id ?? null, limit])
}

export async function authorizedItem(tx: Transaction, actor: Actor, itemId: string, spaceId?: string | null) {
  await checkAccess(tx, actor, null)
  if (spaceId) await authorizeSpace(tx, actor, spaceId)
  const [row] = await tx.rows<CatalogRow>(`
    SELECT ${catalogFields} ${catalogTables}
    WHERE i.workspace_id = $1 AND i.id = $3 AND ${visibleItem}
      AND ($4::text IS NULL OR placements.space_ids ? $4)
  `, [actor.workspaceId, actor.userId, itemId, spaceId ?? null])
  if (!row) throw new ServiceError('NOT_FOUND', 404)
  return row
}

export async function authorizedVersion(tx: Transaction, actor: Actor, id: string, spaceId?: string | null) {
  const [version] = await tx.rows<CatalogVersion>(`
    SELECT id, item_id, revision, name, can_read FROM library_item_versions WHERE workspace_id = $1 AND id = $2
  `, [actor.workspaceId, id])
  if (!version) throw new ServiceError('NOT_FOUND', 404)
  return { version, row: await authorizedItem(tx, actor, version.item_id, spaceId) }
}

export async function placeLibraryItem(tx: Transaction, actor: Actor, sourceId: string, spaceId: string, itemId: string) {
  await authorizeSpace(tx, actor, spaceId)
  if (await spaceSource(tx, actor, spaceId) !== sourceId) throw new ServiceError('INVALID_INPUT', 400)
  await tx.rows(`
    INSERT INTO library_space_items(workspace_id, source_id, space_id, item_id)
    VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING
  `, [actor.workspaceId, sourceId, spaceId, itemId])
}

export async function recordLibraryUse(tx: Transaction, actor: Actor, itemId: string, spaceId?: string | null) {
  await authorizedItem(tx, actor, itemId, spaceId)
  await tx.rows(`
    INSERT INTO library_item_recents(workspace_id, item_id, user_id) VALUES ($1,$2,$3)
    ON CONFLICT (workspace_id, item_id, user_id) DO UPDATE SET used_at = clock_timestamp()
  `, [actor.workspaceId, itemId, actor.userId])
}
