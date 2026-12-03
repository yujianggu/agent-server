import type { Conversation, ConversationEvent, FileRef, Message, Turn } from '@agent-server/protocol'
import type { Transaction } from './database.js'
import { authorizeSpace } from './library-access.js'

import { ServiceError as StoreError } from '../../service-error.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'

export { StoreError }
export type { Actor }
import type { Execution } from '../../modules/turns/ports/turn-repository.js'
export type { Execution }

export type ConversationRow = {
  id: string
  workspace_id: string
  owner_id: string
  project_id: string | null
  library_space_id: string | null
  title: string
  provider_id: 'codex'
  default_expert_id: string | null
  last_activity_at: Date
  last_event_seq: number
  events_pruned_through_seq: number
  pinned_at: Date | null
  archived_at: Date | null
}

export type MessageRow = {
  id: string
  role: Message['role']
  body: string
  reply_to_turn_id: string | null
  message_seq: number
  created_at: Date
  file_refs?: FileRef[] | null
}

export type TurnRow = {
  id: string
  user_message_id: string
  expert_id?: string | null
  expert_name?: string | null
  expert_version?: number | null
  status: Turn['status']
  error_code: string | null
  execution_outcome: Turn['outcome']
}

export function conversation(row: ConversationRow): Conversation {
  return {
    id: row.id,
    title: row.title,
    projectId: row.project_id,
    ...(row.library_space_id ? { librarySpaceId: row.library_space_id } : {}),
    providerId: row.provider_id,
    defaultExpertId: row.default_expert_id,
    pinned: row.pinned_at !== null,
    archived: row.archived_at !== null,
    updatedAt: row.last_activity_at.toISOString(),
  }
}

export function message(row: MessageRow): Message {
  return {
    id: row.id,
    role: row.role,
    text: row.body,
    turnId: row.reply_to_turn_id,
    sequence: row.message_seq,
    createdAt: row.created_at.toISOString(),
    ...(row.file_refs?.length ? { fileRefs: row.file_refs } : {}),
  }
}

export function turn(row: TurnRow): Turn {
  return {
    id: row.id,
    userMessageId: row.user_message_id,
    ...(row.expert_id && row.expert_name && row.expert_version
      ? { expert: { id: row.expert_id, name: row.expert_name, version: row.expert_version } } : {}),
    status: row.status,
    errorCode: row.error_code,
    outcome: row.execution_outcome,
  }
}

export const activeTurnPredicate = "status IN ('queued', 'running', 'stopping')"

export function requiredRow<T>(rows: T[]): T {
  const row = rows[0]
  if (!row) throw new Error('Expected storage row')
  return row
}

export const fileRefsQuery = `
  (SELECT jsonb_agg(jsonb_build_object('kind', f.kind, 'id', f.file_id) ORDER BY f.position)
   FROM message_files f WHERE f.message_id = m.id)
`

export const visiblePredicate = `
  c.workspace_id = $1 AND c.owner_id = $2
  AND EXISTS (
    SELECT 1 FROM workspace_memberships w JOIN users u ON u.id = w.user_id AND u.active
      WHERE w.workspace_id = c.workspace_id AND w.user_id = c.owner_id AND w.active
  )
  AND (c.project_id IS NULL OR EXISTS (
    SELECT 1 FROM project_memberships p
      WHERE p.workspace_id = c.workspace_id AND p.project_id = c.project_id AND p.user_id = c.owner_id AND p.active
  ))
  AND (c.library_space_id IS NULL OR EXISTS (
    SELECT 1 FROM library_space_memberships membership
    JOIN library_spaces space ON (space.workspace_id, space.id) = (membership.workspace_id, membership.space_id)
    WHERE space.workspace_id = c.workspace_id AND space.id = c.library_space_id AND space.archived_at IS NULL
      AND membership.user_id = c.owner_id AND membership.active
  ))
`

export const conversationColumns = 'c.*, s.pinned_at, s.archived_at'
export const stateJoin = `
  LEFT JOIN conversation_user_states s
    ON (s.workspace_id, s.conversation_id, s.user_id) = (c.workspace_id, c.id, c.owner_id)
`

export async function visibleConversation(
  tx: Transaction,
  actor: Actor,
  id: string,
  lock: 'read' | 'write' = 'read',
): Promise<ConversationRow> {
  const rowLock = lock === 'write' ? 'FOR UPDATE OF c' : 'FOR SHARE OF c'
  const [row] = await tx.rows<ConversationRow>(`
    SELECT ${conversationColumns}
    FROM conversations c ${stateJoin}
    WHERE ${visiblePredicate} AND c.id = $3
    ${rowLock}
  `, [actor.workspaceId, actor.userId, id])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  return row
}

// New bindings take this lock before membership checks. Existing chats already hold a conversation row lock.
export async function lockActiveProject(tx: Transaction, workspaceId: string, id: string): Promise<void> {
  const rows = await tx.rows('SELECT 1 FROM projects WHERE workspace_id = $1 AND id = $2 AND removed_at IS NULL FOR SHARE',
    [workspaceId, id])
  if (!rows.length) throw new StoreError('FORBIDDEN', 403)
}

export async function checkAccess(tx: Transaction, actor: Actor, projectId: string | null, librarySpaceId?: string | null): Promise<void> {
  const member = await tx.rows(`
    SELECT 1 FROM workspace_memberships w JOIN users u ON u.id = w.user_id AND u.active
    WHERE w.workspace_id = $1 AND w.user_id = $2 AND w.active
    FOR SHARE
  `, [actor.workspaceId, actor.userId])
  if (member.length === 0) throw new StoreError('FORBIDDEN', 403)
  if (projectId !== null) {
    const project = await tx.rows(`
      SELECT 1 FROM project_memberships
      WHERE workspace_id = $1 AND user_id = $2 AND project_id = $3 AND active
      FOR SHARE
    `, [actor.workspaceId, actor.userId, projectId])
    if (project.length === 0) throw new StoreError('FORBIDDEN', 403)
  }
  if (librarySpaceId) await authorizeSpace(tx, actor, librarySpaceId)
}

type EventPayload = { [Event in ConversationEvent as Event['type']]: Event['data'] }

export async function appendEvent<Type extends keyof EventPayload>(
  tx: Transaction,
  ids: Pick<Execution, 'workspaceId' | 'conversationId' | 'turnId'>,
  type: Type,
  data: EventPayload[Type],
): Promise<void> {
  const conversation = requiredRow(await tx.rows<{ last_event_seq: number }>(`
    UPDATE conversations SET last_event_seq = last_event_seq + 1
    WHERE workspace_id = $1 AND id = $2 RETURNING last_event_seq
  `, [ids.workspaceId, ids.conversationId]))
  await tx.rows(`
    INSERT INTO conversation_events (workspace_id, conversation_id, seq, turn_id, type, payload)
    VALUES ($1, $2, $3, $4, $5, $6)
  `, [ids.workspaceId, ids.conversationId, conversation.last_event_seq, ids.turnId, type, JSON.stringify(data)])
}

export async function nextMessageSequence(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
): Promise<number> {
  const row = requiredRow(await tx.rows<{ last_message_seq: number }>(`
    UPDATE conversations SET last_message_seq = last_message_seq + 1
    WHERE workspace_id = $1 AND id = $2 RETURNING last_message_seq
  `, [workspaceId, conversationId]))
  return row.last_message_seq
}
