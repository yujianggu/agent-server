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
import { directoryNameKey } from './directory-names.js'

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
    SELECT kind FROM library_sources WHERE workspace_id = $1 AND source_id = $2
  `, [actor.workspaceId, sourceId])
  if (!source) throw new ServiceError('NOT_FOUND', 404)
  return source.kind
}

export async function spaceSource(tx: Transaction, actor: Actor, spaceId: string) {
  const [space] = await tx.rows<{ source_id: string }>(`
    SELECT source_id FROM library_spaces WHERE workspace_id = $1 AND space_id = $2
  `, [actor.workspaceId, spaceId])
  if (!space) throw new ServiceError('NOT_FOUND', 404)
  return space.source_id
}

async function readSpace(tx: Transaction, actor: Actor, id: string): Promise<LibrarySpace> {
  const role = await authorizeSpace(tx, actor, id)
  const [space] = await tx.rows<Omit<SpaceRow, 'role'>>(`
    SELECT space_id AS id, source_id, name, overview_markdown, overview_revision
    FROM library_spaces WHERE workspace_id = $1 AND space_id = $2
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
  const parameters = ids.map((_, i) => `$${i + 2}`).join(', ')
  const members = await tx.rows(`
    SELECT w.user_id FROM workspace_memberships w JOIN users u ON u.user_id = w.user_id
    WHERE w.workspace_id = $1 AND w.user_id IN (${parameters}) AND w.active AND u.active FOR SHARE
  `, [actor.workspaceId, ...ids])
  if (members.length !== ids.length) throw new ServiceError('NOT_FOUND', 404)
  const rows = ids.map((_, i) => `($1, $2, $${i + 3}, 'member')`).join(', ')
  await tx.rows(`
    INSERT INTO library_space_memberships (workspace_id, space_id, user_id, role) VALUES ${rows}
    ON CONFLICT (workspace_id, space_id, user_id) DO UPDATE SET active = true
  `, [actor.workspaceId, spaceId, ...ids])
}

export function createLibrarySpaces(database: Database) {
  return {
    sources(actor: Actor): Promise<LibrarySource[]> {
      return database.transaction(async (tx) => {
        await checkAccess(tx, actor, null)
        const kinds = Object.keys(sourceNames) as LibrarySourceKind[]
        for (const kind of kinds) {
          await tx.rows(`
            INSERT INTO library_sources(workspace_id, source_id, kind) VALUES ($1, $2, $3)
            ON CONFLICT (workspace_id, kind) DO NOTHING
          `, [actor.workspaceId, randomUUID(), kind])
        }
        const sources = await tx.rows<{ id: string; kind: LibrarySourceKind }>(`
          SELECT source_id AS id, kind FROM library_sources WHERE workspace_id = $1
        `, [actor.workspaceId])
        const spaces = await tx.rows<SpaceRow>(`
          SELECT s.space_id AS id, s.source_id, s.name, m.role
          FROM library_spaces s JOIN library_space_memberships m
            ON (m.workspace_id, m.space_id) = (s.workspace_id, s.space_id)
          WHERE s.workspace_id = $1 AND m.user_id = $2 AND m.active AND s.archived_at IS NULL
          ORDER BY s.name, s.space_id
        `, [actor.workspaceId, actor.userId])
        return [...sources].sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind)).map(({ id, kind }) => ({
          id, kind, name: sourceNames[kind],
          spaces: spaces.filter(({ source_id }) => source_id === id).map(spaceSummary),
        }))
      })
    },
    members(actor: Actor, sourceId: string): Promise<LibraryMember[]> {
      return database.transaction(async (tx) => {
        await sourceKind(tx, actor, sourceId)
        return tx.rows<LibraryMember>(`
          SELECT u.user_id AS id, COALESCE(NULLIF(u.display_name, ''), u.user_id) AS "displayName"
          FROM users u JOIN workspace_memberships w ON w.user_id = u.user_id
          WHERE w.workspace_id = $1 AND w.user_id <> $2 AND w.active AND u.active
          ORDER BY u.display_name, u.user_id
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
        const inserted = await tx.run(`
          INSERT INTO library_spaces (workspace_id, space_id, source_id, name, name_key) VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT DO NOTHING
        `, [actor.workspaceId, id, input.sourceId, input.name, directoryNameKey(input.name)])
        if (!inserted) throw new ServiceError('LIBRARY_SPACE_NAME_CONFLICT', 409)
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
        const changed = await tx.run(`
          UPDATE library_spaces SET overview_markdown = $3, overview_revision = overview_revision + 1,
            overview_edited_by = $5, overview_edited_at = clock_timestamp()
          WHERE workspace_id = $1 AND space_id = $2 AND overview_revision::bigint = $4::bigint
        `, [actor.workspaceId, id, input.markdown, input.revision, actor.userId])
        if (!changed) throw new ServiceError('LIBRARY_REVISION_CONFLICT', 409)
        return readSpace(tx, actor, id)
      })
    },
    renameSpace(actor: Actor, id: string, name: string) {
      return database.transaction(async (tx) => {
        await authorizeSpaceOwner(tx, actor, id)
        try {
          await tx.rows('UPDATE library_spaces SET name = $3, name_key = $4 WHERE workspace_id = $1 AND space_id = $2',
            [actor.workspaceId, id, name, directoryNameKey(name)])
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
        await tx.rows('UPDATE library_spaces SET archived_at = clock_timestamp() WHERE workspace_id = $1 AND space_id = $2', [actor.workspaceId, id])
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
