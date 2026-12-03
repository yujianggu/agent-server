import { conversationEventSchema, idSchema } from '@agent-server/protocol'
import type { Conversation, ConversationDetail, ConversationEvent, FileRef, Message, Page, Project, ViewStateInput } from '@agent-server/protocol'
import type { Database, Transaction } from './database.js'
import { authorizedVersion } from './library-catalog.js'
import { lockProjectNames, projectDirectoryKey } from './project-directory-names.js'
import {
  activeTurnPredicate, checkAccess, conversation, conversationColumns, fileRefsQuery, message, stateJoin, StoreError, turn,
  visibleConversation, visiblePredicate,
} from './model.js'
import type { Actor, ConversationRow, MessageRow, TurnRow } from './model.js'

import type { ConversationQuery, ConversationRepository } from '../../modules/conversations/ports/conversation-repository.js'

function cursorKey(cursor?: string): [string | null, string | null] {
  if (cursor === undefined) return [null, null]
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (Array.isArray(decoded) && decoded.length === 2 && typeof decoded[0] === 'string'
      && new Date(decoded[0]).toISOString() === decoded[0] && idSchema.safeParse(decoded[1]).success) {
      return [decoded[0], decoded[1]]
    }
  } catch {
    // A malformed key and malformed JSON both use the same public error.
  }
  throw new StoreError('INVALID_CURSOR', 400)
}

function beforeSequence(before?: string): number | null {
  if (before === undefined) return null
  const value = Number(before)
  if (!/^\d+$/.test(before) || !Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new StoreError('INVALID_CURSOR', 400)
  }
  return value
}

async function messagePage(tx: Transaction, id: string, before: number | null, limit: number): Promise<Page<Message>> {
  const rows = await tx.rows<MessageRow>(`
    SELECT m.*, ${fileRefsQuery} AS file_refs FROM messages m
    WHERE m.conversation_id = $1 AND ($2::integer IS NULL OR m.message_seq < $2)
    ORDER BY m.message_seq DESC LIMIT $3
  `, [id, before, limit + 1])
  const items = rows.slice(0, limit).reverse().map(message)
  return { items, nextCursor: rows.length > limit ? String(items[0]?.sequence) : null }
}

export class ConversationQueries implements ConversationRepository {
  constructor(private readonly database: Database) {}

  authorize(actor: Actor, projectId: string | null = null, librarySpaceId?: string | null): Promise<void> {
    return this.database.transaction((tx) => checkAccess(tx, actor, projectId, librarySpaceId))
  }

  libraryContext(actor: Actor, id: string) {
    return this.database.transaction(async (tx) => {
      const row = await visibleConversation(tx, actor, id)
      const versions = await tx.rows<{ library_version_id: string }>(`
        SELECT DISTINCT library_version_id FROM message_files
        WHERE workspace_id = $1 AND conversation_id = $2 AND library_version_id IS NOT NULL
      `, [actor.workspaceId, id])
      return { spaceId: row.library_space_id, refs: versions.map((version) => ({ kind: 'library-version' as const, id: version.library_version_id })) }
    })
  }

  authorizeConversation(actor: Actor, id: string, refs: readonly FileRef[]): Promise<void> {
    return this.database.transaction(async (tx) => {
      const row = await visibleConversation(tx, actor, id)
      for (const ref of refs) {
        if (ref.kind === 'library-version') await authorizedVersion(tx, actor, ref.id, row.library_space_id)
      }
    })
  }

  ensureLocalActor(actor: Actor, projects: Project[] = []): Promise<void> {
    return this.database.transaction(async (tx) => {
      await tx.rows('INSERT INTO workspaces (id) VALUES ($1) ON CONFLICT DO NOTHING', [actor.workspaceId])
      await tx.rows('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [actor.userId])
      await tx.rows(`
        INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING
      `, [actor.workspaceId, actor.userId])
      if (projects.length) await lockProjectNames(tx, actor.userId)
      for (const project of projects) {
        const inserted = await tx.rows(`
          INSERT INTO projects (workspace_id, id, name, icon, created_at, directory_owner_id, directory_name_key)
          VALUES ($1, $2, $3, $4, NULL, $5, $6) ON CONFLICT DO NOTHING RETURNING id
        `, [actor.workspaceId, project.id, project.name, project.icon ?? null, actor.userId, projectDirectoryKey(project.name)])
        if (!inserted.length && project.icon) {
          await tx.rows(`
            UPDATE projects SET icon = $3 WHERE workspace_id = $1 AND id = $2 AND icon IS NULL AND removed_at IS NULL
          `, [actor.workspaceId, project.id, project.icon])
        }
        await tx.rows(`
          INSERT INTO project_memberships (workspace_id, project_id, user_id, role)
          SELECT workspace_id, id, $3, $4 FROM projects WHERE workspace_id = $1 AND id = $2 AND removed_at IS NULL FOR SHARE
          ON CONFLICT DO NOTHING
        `, [actor.workspaceId, project.id, actor.userId, inserted.length ? 'owner' : 'member'])
      }
    })
  }

  projects(actor: Actor): Promise<Project[]> {
    return this.database.transaction(async (tx) => {
      const rows = await tx.rows<{ id: string; name: string; icon: string | null }>(`
        SELECT p.id, p.name, p.icon
        FROM projects p
        JOIN project_memberships m ON m.workspace_id = p.workspace_id AND m.project_id = p.id AND m.active
        JOIN workspace_memberships w ON w.workspace_id = m.workspace_id AND w.user_id = m.user_id AND w.active
        WHERE p.workspace_id = $1 AND m.user_id = $2 AND p.removed_at IS NULL
        ORDER BY p.name, p.id
      `, [actor.workspaceId, actor.userId])
      return rows.map(({ id, name, icon }) => ({ id, name, ...(icon === null ? {} : { icon }) }))
    })
  }

  list(actor: Actor, query: ConversationQuery): Promise<Page<Conversation>> {
    const [sortTime, id] = cursorKey(query.cursor)
    const orderBy = query.view === 'pinned' ? 's.pinned_at' : 'c.last_activity_at'
    const group = query.view === 'pinned' ? 's.pinned_at IS NOT NULL' : 'TRUE'
    return this.database.transaction(async (tx) => {
      const rows = await tx.rows<ConversationRow & { sort_time: Date }>(`
        SELECT ${conversationColumns}, ${orderBy} AS sort_time
        FROM conversations c ${stateJoin}
        WHERE ${visiblePredicate} AND s.archived_at IS NULL AND ${group}
          AND ($3::text IS NULL OR c.project_id = $3)
          AND ($4::text IS NULL OR strpos(lower(c.title), lower($4)) > 0)
          AND ($5::timestamptz IS NULL OR (${orderBy}, c.id) < ($5, $6::uuid))
          AND ($8::uuid IS NULL OR c.library_space_id = $8)
        ORDER BY ${orderBy} DESC, c.id DESC LIMIT $7
      `, [actor.workspaceId, actor.userId, query.projectId ?? null, query.q ?? null, sortTime, id, query.limit + 1, query.librarySpaceId ?? null])
      const page = rows.slice(0, query.limit)
      const last = page.at(-1)
      return {
        items: page.map(conversation),
        nextCursor: last && rows.length > query.limit
          ? Buffer.from(JSON.stringify([last.sort_time.toISOString(), last.id])).toString('base64url')
          : null,
      }
    })
  }

  detail(actor: Actor, id: string, limit: number): Promise<ConversationDetail> {
    return this.database.transaction(async (tx) => {
      const row = await visibleConversation(tx, actor, id)
      const page = await messagePage(tx, id, null, limit)
      const turns = (await tx.rows<TurnRow>(`
        SELECT t.* FROM turns t JOIN messages m ON m.id = t.user_message_id
        WHERE t.conversation_id = $1 AND (
          m.message_seq >= $2 OR t.${activeTurnPredicate} OR EXISTS (
            SELECT 1 FROM messages reply WHERE reply.reply_to_turn_id = t.id AND reply.message_seq >= $2
          )
        )
        ORDER BY m.message_seq, t.attempt
      `, [id, page.items[0]?.sequence ?? 0])).map(turn)
      return {
        conversation: conversation(row),
        messages: page.items,
        turns,
        activeTurn: turns.find(({ status }) => status === 'queued' || status === 'running' || status === 'stopping') ?? null,
        cursor: row.last_event_seq,
        nextCursor: page.nextCursor,
      }
    })
  }

  messages(actor: Actor, id: string, before: string | undefined, limit: number): Promise<Page<Message>> {
    const sequence = beforeSequence(before)
    return this.database.transaction(async (tx) => {
      await visibleConversation(tx, actor, id)
      return messagePage(tx, id, sequence, limit)
    })
  }

  viewState(actor: Actor, id: string, patch: ViewStateInput): Promise<Conversation> {
    return this.database.transaction(async (tx) => {
      await visibleConversation(tx, actor, id, 'write')
      await tx.rows(`
        INSERT INTO conversation_user_states (workspace_id, conversation_id, user_id, pinned_at, archived_at)
        VALUES ($1, $2, $3, CASE WHEN $4 THEN clock_timestamp() END, CASE WHEN $5 THEN clock_timestamp() END)
        ON CONFLICT (workspace_id, conversation_id, user_id) DO UPDATE SET
          pinned_at = CASE WHEN $4 THEN COALESCE(conversation_user_states.pinned_at, clock_timestamp())
            WHEN $4 = false THEN NULL ELSE conversation_user_states.pinned_at END,
          archived_at = CASE WHEN $5 THEN COALESCE(conversation_user_states.archived_at, clock_timestamp())
            WHEN $5 = false THEN NULL ELSE conversation_user_states.archived_at END
      `, [actor.workspaceId, id, actor.userId, patch.pinned ?? null, patch.archived ?? null])
      return conversation(await visibleConversation(tx, actor, id))
    })
  }

  events(actor: Actor, id: string, after: number): Promise<ConversationEvent[]> {
    return this.database.transaction(async (tx) => {
      const row = await visibleConversation(tx, actor, id)
      if (after < row.events_pruned_through_seq) throw new StoreError('CURSOR_EXPIRED', 410)
      if (after > row.last_event_seq) throw new StoreError('INVALID_CURSOR', 400)
      const events = await tx.rows<{ turn_id: string; seq: number; type: string; payload: unknown; occurred_at: Date }>(`
        SELECT turn_id, seq, type, payload, occurred_at FROM conversation_events
        WHERE conversation_id = $1 AND seq > $2 ORDER BY seq LIMIT 128
      `, [id, after])
      return events.map((event) => conversationEventSchema.parse({
        conversationId: id, turnId: event.turn_id, seq: event.seq,
        type: event.type, data: event.payload, occurredAt: event.occurred_at.toISOString(),
      }))
    })
  }
}
