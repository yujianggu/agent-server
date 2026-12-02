import { randomUUID } from 'node:crypto'
import type {
  CreateLibrarySpaceInput, LibraryMember, LibrarySource, LibrarySourceKind, LibrarySpace,
  LibrarySpaceSummary, UpdateLibraryOverviewInput,
} from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import type { Database, Transaction } from './database.js'
import { claimRequest, recordRequest, requestKey } from './idempotency.js'
import { authorizeSpace, authorizeSpaceOwner } from './library-access.js'
import { checkAccess } from './model.js'

const sourceNames = {
  model: '模型存储空间',
  feishu: '飞书存储空间',
  bos: '百度智能云 BOS',
} as const

type SpaceRow = {
  id: string
  source_id: string
  name: string
  role: LibrarySpaceSummary['role']
  overview_markdown: string
  overview_revision: number
}

const spaceSummary = ({ id, name, source_id: sourceId, role }: SpaceRow): LibrarySpaceSummary => ({ id, sourceId, name, role })

export async function sourceKind(tx: Transaction, actor: Actor, sourceId: string) {
  await checkAccess(tx, actor, null)
  const [source] = await tx.rows<{ kind: LibrarySourceKind }>(`
    SELECT kind FROM library_sources WHERE workspace_id = $1 AND id = $2
  `, [actor.workspaceId, sourceId])
  if (!source) throw new ServiceError('NOT_FOUND', 404)
  return source.kind
}

export async function spaceSource(tx: Transaction, actor: Actor, spaceId: string) {
  const [space] = await tx.rows<{ source_id: string }>(`
    SELECT source_id FROM library_spaces WHERE workspace_id = $1 AND id = $2
  `, [actor.workspaceId, spaceId])
  if (!space) throw new ServiceError('NOT_FOUND', 404)
  return space.source_id
}

async function readSpace(tx: Transaction, actor: Actor, id: string): Promise<LibrarySpace> {
  const role = await authorizeSpace(tx, actor, id)
  const [space] = await tx.rows<Omit<SpaceRow, 'role'>>(`
    SELECT id, source_id, name, overview_markdown, overview_revision
    FROM library_spaces WHERE workspace_id = $1 AND id = $2
  `, [actor.workspaceId, id])
  if (!space) throw new ServiceError('NOT_FOUND', 404)
  return {
    ...spaceSummary({ ...space, role }),
    overview: { markdown: space.overview_markdown, revision: space.overview_revision },
  }
}

async function addMemberRows(tx: Transaction, actor: Actor, spaceId: string, userIds: string[]) {
  const ids = [...new Set(userIds)].filter((id) => id !== actor.userId)
  if (!ids.length) return
  const added = await tx.rows(`
    INSERT INTO library_space_memberships (workspace_id, space_id, user_id, role)
    SELECT w.workspace_id, $2, w.user_id, 'member'
    FROM workspace_memberships w JOIN users u ON u.id = w.user_id
    WHERE w.workspace_id = $1 AND w.user_id = ANY($3::text[]) AND w.active AND u.active
    ON CONFLICT (workspace_id, space_id, user_id) DO UPDATE SET active = true
    RETURNING user_id
  `, [actor.workspaceId, spaceId, ids])
  if (added.length !== ids.length) throw new ServiceError('NOT_FOUND', 404)
}

export function createLibrarySpaces(database: Database) {
  return {
    sources(actor: Actor): Promise<LibrarySource[]> {
      return database.transaction(async (tx) => {
        await checkAccess(tx, actor, null)
        const kinds = Object.keys(sourceNames) as LibrarySourceKind[]
        await tx.rows(`
          INSERT INTO library_sources(workspace_id, id, kind)
          SELECT $1, ids.id, ids.kind FROM unnest($2::uuid[], $3::text[]) AS ids(id, kind)
          ON CONFLICT (workspace_id, kind) DO NOTHING
        `, [actor.workspaceId, kinds.map(() => randomUUID()), kinds])
        const sources = await tx.rows<{ id: string; kind: LibrarySourceKind }>(`
          SELECT id, kind FROM library_sources WHERE workspace_id = $1 ORDER BY array_position($2::text[], kind)
        `, [actor.workspaceId, kinds])
        const spaces = await tx.rows<SpaceRow>(`
          SELECT s.id, s.source_id, s.name, m.role
          FROM library_spaces s JOIN library_space_memberships m
            ON (m.workspace_id, m.space_id) = (s.workspace_id, s.id)
          WHERE s.workspace_id = $1 AND m.user_id = $2 AND m.active AND s.archived_at IS NULL
          ORDER BY s.name, s.id
        `, [actor.workspaceId, actor.userId])
        return sources.map(({ id, kind }) => ({
          id, kind, name: sourceNames[kind],
          spaces: spaces.filter(({ source_id }) => source_id === id).map(spaceSummary),
        }))
      })
    },
    members(actor: Actor, sourceId: string): Promise<LibraryMember[]> {
      return database.transaction(async (tx) => {
        await sourceKind(tx, actor, sourceId)
        return tx.rows<LibraryMember>(`
          SELECT u.id, COALESCE(NULLIF(u.display_name, ''), u.id) AS "displayName"
          FROM users u JOIN workspace_memberships w ON w.user_id = u.id
          WHERE w.workspace_id = $1 AND w.user_id <> $2 AND w.active AND u.active
          ORDER BY u.display_name, u.id
        `, [actor.workspaceId, actor.userId])
      })
    },
    space(actor: Actor, id: string) {
      return database.transaction((tx) => readSpace(tx, actor, id))
    },
    createSpace(actor: Actor, key: string, input: CreateLibrarySpaceInput): Promise<LibrarySpace> {
      return database.transaction(async (tx) => {
        await sourceKind(tx, actor, input.sourceId)
        const request = requestKey(actor, input.sourceId, 'library.space.create', key)
        const replay = await claimRequest<LibrarySpace>(tx, request, input)
        if (replay) return readSpace(tx, actor, replay.id)
        const id = randomUUID()
        const inserted = await tx.rows(`
          INSERT INTO library_spaces (workspace_id, id, source_id, name) VALUES ($1,$2,$3,$4)
          ON CONFLICT DO NOTHING RETURNING id
        `, [actor.workspaceId, id, input.sourceId, input.name])
        if (!inserted.length) throw new ServiceError('LIBRARY_SPACE_NAME_CONFLICT', 409)
        await tx.rows(`
          INSERT INTO library_space_memberships (workspace_id, space_id, user_id, role) VALUES ($1,$2,$3,'owner')
        `, [actor.workspaceId, id, actor.userId])
        await addMemberRows(tx, actor, id, input.memberIds ?? [])
        const space = await readSpace(tx, actor, id)
        await recordRequest(tx, request, space)
        return space
      })
    },
    updateOverview(actor: Actor, id: string, input: UpdateLibraryOverviewInput) {
      return database.transaction(async (tx) => {
        await authorizeSpaceOwner(tx, actor, id)
        const changed = await tx.rows(`
          UPDATE library_spaces SET overview_markdown = $3, overview_revision = overview_revision + 1,
            overview_edited_by = $5, overview_edited_at = clock_timestamp()
          WHERE workspace_id = $1 AND id = $2 AND overview_revision::bigint = $4::bigint RETURNING id
        `, [actor.workspaceId, id, input.markdown, input.revision, actor.userId])
        if (!changed.length) throw new ServiceError('LIBRARY_REVISION_CONFLICT', 409)
        return readSpace(tx, actor, id)
      })
    },
    renameSpace(actor: Actor, id: string, name: string) {
      return database.transaction(async (tx) => {
        await authorizeSpaceOwner(tx, actor, id)
        const conflicts = await tx.rows(`
          SELECT 1 FROM library_spaces other
          WHERE other.workspace_id = $1 AND other.id <> $2 AND other.archived_at IS NULL AND lower(other.name) = lower($3)
            AND other.source_id = (SELECT source_id FROM library_spaces WHERE workspace_id = $1 AND id = $2)
        `, [actor.workspaceId, id, name])
        if (conflicts.length) throw new ServiceError('LIBRARY_SPACE_NAME_CONFLICT', 409)
        try {
          await tx.rows('UPDATE library_spaces SET name = $3 WHERE workspace_id = $1 AND id = $2', [actor.workspaceId, id, name])
        } catch (error) {
          if (typeof error === 'object' && error && 'code' in error && error.code === '23505') {
            throw new ServiceError('LIBRARY_SPACE_NAME_CONFLICT', 409)
          }
          throw error
        }
        return readSpace(tx, actor, id)
      })
    },
    archiveSpace(actor: Actor, id: string) {
      return database.transaction(async (tx) => {
        await authorizeSpaceOwner(tx, actor, id)
        await tx.rows('UPDATE library_spaces SET archived_at = clock_timestamp() WHERE workspace_id = $1 AND id = $2', [actor.workspaceId, id])
        return { id }
      })
    },
    addMember(actor: Actor, id: string, userId: string) {
      return database.transaction(async (tx) => {
        await authorizeSpaceOwner(tx, actor, id)
        await addMemberRows(tx, actor, id, [userId])
        return { id: userId }
      })
    },
    removeMember(actor: Actor, id: string, userId: string) {
      return database.transaction(async (tx) => {
        await authorizeSpaceOwner(tx, actor, id)
        if (userId === actor.userId) throw new ServiceError('FORBIDDEN', 403)
        await tx.rows(`
          UPDATE library_space_memberships SET active = false
          WHERE workspace_id = $1 AND space_id = $2 AND user_id = $3
        `, [actor.workspaceId, id, userId])
        return { id: userId }
      })
    },
  }
}
