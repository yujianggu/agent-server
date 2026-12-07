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
  type?: LibraryItemType | readonly LibraryItemType[]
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

const placements = `
  FROM library_space_items l
  JOIN library_spaces p ON (p.workspace_id, p.space_id) = (l.workspace_id, l.space_id)
  JOIN library_space_memberships m ON (m.workspace_id, m.space_id) = (p.workspace_id, p.space_id)
  WHERE l.workspace_id = i.workspace_id AND l.item_id = i.item_id
    AND p.archived_at IS NULL AND m.user_id = $2 AND m.active
`

function catalogFields(tx: Transaction) {
  const aggregate = { postgres: 'jsonb_agg', mysql: 'JSON_ARRAYAGG', sqlite: 'json_group_array' }[tx.engine ?? 'postgres']
  return `
    i.item_id AS id, i.source_id, s.kind, i.remote_key, i.name, i.item_type, i.source_url, i.updated_at, i.version_id,
    v.can_read, saved_item.item_id IS NOT NULL AS saved,
    (SELECT COALESCE(${aggregate}(l.space_id), '[]') ${placements}) AS space_ids
  `
}

const catalogTables = `
  FROM library_items i
  JOIN library_sources s ON (s.workspace_id, s.source_id) = (i.workspace_id, i.source_id)
  LEFT JOIN library_item_versions v ON (v.workspace_id, v.version_id) = (i.workspace_id, i.version_id)
  LEFT JOIN library_item_saves saved_item ON (saved_item.workspace_id, saved_item.item_id) = (i.workspace_id, i.item_id)
    AND saved_item.user_id = $2
`
const visibleItem = `(
  ($4::uuid IS NULL AND saved_item.item_id IS NOT NULL)
  OR EXISTS (SELECT 1 ${placements} AND ($4::uuid IS NULL OR l.space_id = $4))
)`

function sortedPlacements<T extends CatalogRow>(row: T): T {
  return { ...row, space_ids: [...row.space_ids].sort() }
}

export async function readCatalogPage(
  tx: Transaction, actor: Actor, query: CatalogQuery, cursor: CursorPosition | undefined, limit: number,
) {
  await checkAccess(tx, actor, null)
  if (query.spaceId) await authorizeSpace(tx, actor, query.spaceId)
  const sort = query.view === 'recent' ? 'recent.used_at' : 'i.updated_at'
  const types = typeof query.type === 'string' ? [query.type] : query.type ?? []
  const typeParameters = types.map((_, index) => `$${index + 10}`).join(', ')
  const rows = await tx.rows<CatalogPageRow>(`
    SELECT ${catalogFields(tx)}, ${sort} AS sort_at ${catalogTables}
    LEFT JOIN library_item_recents recent ON (recent.workspace_id, recent.item_id) = (i.workspace_id, i.item_id) AND recent.user_id = $2
    WHERE i.workspace_id = $1 AND ${visibleItem}
      AND ($3::uuid IS NULL OR i.source_id = $3)
      AND ($5::text IS NULL OR strpos(lower(i.name), lower($5)) > 0)
      AND ($6::text <> 'mine' OR saved_item.item_id IS NOT NULL)
      AND ($6 <> 'recent' OR recent.used_at IS NOT NULL)
      AND ($7::timestamptz IS NULL OR (${sort}, i.item_id) < ($7::timestamptz, $8::uuid))
      ${types.length ? `AND i.item_type IN (${typeParameters})` : ''}
    ORDER BY ${sort} DESC, i.item_id DESC LIMIT $9
  `, [actor.workspaceId, actor.userId, query.sourceId ?? null, query.spaceId ?? null,
    query.q ?? null, query.view, cursor?.time ?? null, cursor?.id ?? null, limit, ...types])
  return rows.map(sortedPlacements)
}

export async function authorizedItem(tx: Transaction, actor: Actor, itemId: string, spaceId?: string | null) {
  await checkAccess(tx, actor, null)
  if (spaceId) await authorizeSpace(tx, actor, spaceId)
  const [row] = await tx.rows<CatalogRow>(`
    SELECT ${catalogFields(tx)} ${catalogTables}
    WHERE i.workspace_id = $1 AND i.item_id = $3 AND ${visibleItem}
  `, [actor.workspaceId, actor.userId, itemId, spaceId ?? null])
  if (!row) throw new ServiceError('NOT_FOUND', 404)
  return sortedPlacements(row)
}

export async function authorizedVersion(tx: Transaction, actor: Actor, id: string, spaceId?: string | null) {
  const [version] = await tx.rows<CatalogVersion>(`
    SELECT version_id AS id, item_id, revision, name, can_read FROM library_item_versions WHERE workspace_id = $1 AND version_id = $2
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
