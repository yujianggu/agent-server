import type {
  CreateLibrarySpaceInput, LibraryMember, LibrarySource, LibrarySourceKind, LibrarySpace,
  LibrarySpaceSummary, UpdateLibraryOverviewInput,
} from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import type { Database, Transaction } from './database.js'
import { insertWithIdentity, type IdentityRow } from './generated-identity.js'
import { claimRequest, recordRequest, requestKey } from './idempotency.js'
import { authorizeSpace, authorizeSpaceOwner } from './library-access.js'
import { resolveLibraryReference } from './library-identity.js'
import { checkAccess } from './model.js'
import { directoryNameKey } from './directory-names.js'

const sourceNames = {
  model: '模型存储空间',
  feishu: '飞书存储空间',
  bos: '百度智能云 BOS',
} as const
const sourceKinds = Object.keys(sourceNames) as LibrarySourceKind[]

type SpaceRow = {
  id: string | number
  source_id: string | number
  name: string
  role: LibrarySpaceSummary['role']
  overview_markdown: string
  overview_revision: number
}

const spaceSummary = ({ id, name, source_id: sourceId, role }: SpaceRow): LibrarySpaceSummary => ({
  id: String(id), sourceId: String(sourceId), name, role,
})

export async function sourceKind(tx: Transaction, actor: Actor, sourceId: string) {
  await checkAccess(tx, actor, null)
  const id = await resolveLibraryReference(tx, 'source', sourceId)
  const [source] = await tx.rows<{ kind: LibrarySourceKind }>(`
    SELECT kind FROM library_sources WHERE id = CAST($1 AS BIGINT)
  `, [id])
  if (!source) throw new ServiceError('NOT_FOUND', 404)
  return source.kind
}

export async function spaceSource(tx: Transaction, spaceId: string) {
  const id = await resolveLibraryReference(tx, 'space', spaceId)
  const [space] = await tx.rows<{ source_id: string | number }>(`
    SELECT source_id FROM library_spaces WHERE id = CAST($1 AS BIGINT)
  `, [id])
  if (!space) throw new ServiceError('NOT_FOUND', 404)
  return String(space.source_id)
}

async function readSpace(tx: Transaction, actor: Actor, reference: string): Promise<LibrarySpace> {
  const id = await resolveLibraryReference(tx, 'space', reference)
  const role = await authorizeSpace(tx, actor, id)
  const [space] = await tx.rows<Omit<SpaceRow, 'role'>>(`
    SELECT id, source_id, name, overview_markdown, overview_revision
    FROM library_spaces WHERE id = CAST($1 AS BIGINT)
  `, [id])
  if (!space) throw new ServiceError('NOT_FOUND', 404)
  return {
    ...spaceSummary({ ...space, role }),
    overview: { markdown: space.overview_markdown, revision: space.overview_revision },
  }
}

async function addMemberRows(tx: Transaction, actor: Actor, spaceId: string, userIds: string[]) {
  const ids = [...new Set(userIds)].filter((id) => id !== actor.userId)
  if (!ids.length) return
  const parameters = ids.map((_, i) => `$${i + 1}`).join(', ')
  const members = await tx.rows(`
    SELECT user_id FROM users WHERE user_id IN (${parameters}) AND active FOR SHARE
  `, ids)
  if (members.length !== ids.length) throw new ServiceError('NOT_FOUND', 404)
  const rows = ids.map((_, i) => `(CAST($1 AS BIGINT), $${i + 2}, 'member')`).join(', ')
  await tx.rows(`
    INSERT INTO library_space_memberships (space_id, user_id, role) VALUES ${rows}
    ON CONFLICT (space_id, user_id) DO UPDATE SET active = true
  `, [spaceId, ...ids])
}

async function readSources(tx: Transaction, actor: Actor, sourceId: string | null = null): Promise<LibrarySource[]> {
  const sources = await tx.rows<IdentityRow & { kind: LibrarySourceKind }>(`
    SELECT id, kind FROM library_sources WHERE CAST($1 AS BIGINT) IS NULL OR id = CAST($1 AS BIGINT)
  `, [sourceId])
  const spaces = await tx.rows<SpaceRow>(`
    SELECT s.id, s.source_id, s.name, m.role
    FROM library_spaces s JOIN library_space_memberships m ON m.space_id = s.id
    WHERE m.user_id = $1 AND m.active AND s.archived_at IS NULL
      AND (CAST($2 AS BIGINT) IS NULL OR s.source_id = CAST($2 AS BIGINT))
    ORDER BY s.name, s.id
  `, [actor.userId, sourceId])
  return [...sources].sort((a, b) => sourceKinds.indexOf(a.kind) - sourceKinds.indexOf(b.kind)).map(({ id, kind }) => ({
    id: String(id), kind, name: sourceNames[kind],
    spaces: spaces.filter(({ source_id }) => String(source_id) === String(id)).map(spaceSummary),
  }))
}

export function createLibrarySpaces(database: Database) {
  return {
    sources(actor: Actor): Promise<LibrarySource[]> {
      return database.transaction(async (tx) => {
        await checkAccess(tx, actor, null)
        for (const kind of sourceKinds) {
          await tx.rows(`
            INSERT INTO library_sources(kind) VALUES ($1) ON CONFLICT (kind) DO NOTHING
          `, [kind])
        }
        return readSources(tx, actor)
      })
    },
    source(actor: Actor, reference: string): Promise<LibrarySource> {
      return database.transaction(async (tx) => {
        await checkAccess(tx, actor, null)
        const id = await resolveLibraryReference(tx, 'source', reference)
        const [source] = await readSources(tx, actor, id)
        if (!source) throw new ServiceError('NOT_FOUND', 404)
        return source
      })
    },
    members(actor: Actor, sourceId: string): Promise<LibraryMember[]> {
      return database.transaction(async (tx) => {
        await sourceKind(tx, actor, sourceId)
        return tx.rows<LibraryMember>(`
          SELECT u.user_id AS id, COALESCE(NULLIF(u.display_name, ''), u.user_id) AS "displayName"
          FROM users u WHERE u.user_id <> $1 AND u.active
          ORDER BY u.display_name, u.user_id
        `, [actor.userId])
      })
    },
    space(actor: Actor, id: string) {
      return database.transaction((tx) => readSpace(tx, actor, id))
    },
    createSpace(actor: Actor, key: string, input: CreateLibrarySpaceInput): Promise<LibrarySpace> {
      return database.transaction(async (tx) => {
        const sourceId = await resolveLibraryReference(tx, 'source', input.sourceId)
        await sourceKind(tx, actor, sourceId)
        const request = requestKey(actor, sourceId, 'library.space.create', key)
        const replay = await claimRequest<LibrarySpace>(tx, request, input)
        if (replay) return readSpace(tx, actor, replay.id)
        const id = await insertWithIdentity(tx, `
          INSERT INTO library_spaces (source_id, name, name_key) VALUES (CAST($1 AS BIGINT), $2, $3)
          ON CONFLICT DO NOTHING
        `, [sourceId, input.name, directoryNameKey(input.name)])
        if (!id) throw new ServiceError('LIBRARY_SPACE_NAME_CONFLICT', 409)
        await tx.rows(`
          INSERT INTO library_space_memberships (space_id, user_id, role) VALUES (CAST($1 AS BIGINT), $2, 'owner')
        `, [id, actor.userId])
        await addMemberRows(tx, actor, id, input.memberIds ?? [])
        const space = await readSpace(tx, actor, id)
        await recordRequest(tx, request, space)
        return space
      })
    },
    updateOverview(actor: Actor, reference: string, input: UpdateLibraryOverviewInput) {
      return database.transaction(async (tx) => {
        const id = await resolveLibraryReference(tx, 'space', reference)
        await authorizeSpaceOwner(tx, actor, id)
        const changed = await tx.run(`
          UPDATE library_spaces SET overview_markdown = $2, overview_revision = overview_revision + 1,
            overview_edited_by = $4, overview_edited_at = clock_timestamp()
          WHERE id = CAST($1 AS BIGINT) AND overview_revision = CAST($3 AS BIGINT)
        `, [id, input.markdown, input.revision, actor.userId])
        if (!changed) throw new ServiceError('LIBRARY_REVISION_CONFLICT', 409)
        return readSpace(tx, actor, id)
      })
    },
    renameSpace(actor: Actor, reference: string, name: string) {
      return database.transaction(async (tx) => {
        const id = await resolveLibraryReference(tx, 'space', reference)
        await authorizeSpaceOwner(tx, actor, id)
        try {
          await tx.rows('UPDATE library_spaces SET name = $2, name_key = $3 WHERE id = CAST($1 AS BIGINT)',
            [id, name, directoryNameKey(name)])
        } catch (error) {
          if (typeof error === 'object' && error && 'code' in error && error.code === '23505') {
            throw new ServiceError('LIBRARY_SPACE_NAME_CONFLICT', 409)
          }
          throw error
        }
        return readSpace(tx, actor, id)
      })
    },
    archiveSpace(actor: Actor, reference: string) {
      return database.transaction(async (tx) => {
        const id = await resolveLibraryReference(tx, 'space', reference)
        await authorizeSpaceOwner(tx, actor, id)
        await tx.rows('UPDATE library_spaces SET archived_at = clock_timestamp() WHERE id = CAST($1 AS BIGINT)', [id])
        return { id }
      })
    },
    addMember(actor: Actor, reference: string, userId: string) {
      return database.transaction(async (tx) => {
        const id = await resolveLibraryReference(tx, 'space', reference)
        await authorizeSpaceOwner(tx, actor, id)
        await addMemberRows(tx, actor, id, [userId])
        return { id: userId }
      })
    },
    removeMember(actor: Actor, reference: string, userId: string) {
      return database.transaction(async (tx) => {
        const id = await resolveLibraryReference(tx, 'space', reference)
        await authorizeSpaceOwner(tx, actor, id)
        if (userId === actor.userId) throw new ServiceError('FORBIDDEN', 403)
        await tx.rows(`
          UPDATE library_space_memberships SET active = false
          WHERE space_id = CAST($1 AS BIGINT) AND user_id = $2
        `, [id, userId])
        return { id: userId }
      })
    },
  }
}
