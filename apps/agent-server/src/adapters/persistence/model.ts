import { conversationIdSchema, idSchema, type Conversation, type ConversationEvent, type FileRef, type Message, type Turn } from '@agent-server/protocol'
import type { Transaction } from './database.js'
import { authorizeSpace } from './library-access.js'

import { ServiceError as StoreError } from '../../service-error.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'

export { StoreError }
export type { Actor }
import type { Execution } from '../../modules/turns/ports/turn-repository.js'
export type { Execution }

export type ConversationRow = {
  id: string | number
  workspace_id: string
  owner_id: string
  project_id: string | number
  project_name: string
  project_kind: Conversation['projectKind']
  removed_project_id: string | number | null
  library_space_id: string | number | null
  title: string
  provider_id: 'codex'
  model_id: string | null
  default_expert_id: string | number | null
  last_activity_at: Date
  last_event_seq: number
  events_pruned_through_seq: number
  pinned_at: Date | null
  archived_at: Date | null
}

export type MessageRow = {
  message_id: string
  role: Message['role']
  body: string
  reply_to_turn_id: string | null
  message_seq: number
  created_at: Date
  file_refs?: FileRef[] | null
}

export type TurnRow = {
  turn_id: string
  user_message_id: string
  model_id: string | null
  expert_id?: string | number | null
  expert_name?: string | null
  expert_version?: number | null
  expert_access_source?: NonNullable<Turn['expert']>['source'] | null
  expert_availability_generation?: number
  status: Turn['status']
  feedback: Turn['feedback']
  error_code: string | null
  execution_outcome: Turn['outcome']
}

export function conversation(row: ConversationRow): Conversation {
  return {
    id: String(row.id),
    title: row.title,
    projectId: String(row.project_id),
    projectName: row.project_name,
    projectKind: row.project_kind,
    ...(row.removed_project_id !== null ? { executionReadOnly: true } : {}),
    ...(row.library_space_id === null ? {} : { librarySpaceId: String(row.library_space_id) }),
    providerId: row.provider_id,
    ...(row.model_id === null ? {} : { modelId: row.model_id }),
    defaultExpertId: row.default_expert_id === null ? null : String(row.default_expert_id),
    pinned: row.pinned_at !== null,
    archived: row.archived_at !== null,
    updatedAt: row.last_activity_at.toISOString(),
  }
}

export function message(row: MessageRow): Message {
  return {
    id: row.message_id,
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
    id: row.turn_id,
    userMessageId: row.user_message_id,
    ...(row.model_id === null ? {} : { modelId: row.model_id }),
    ...(row.expert_id && row.expert_name && row.expert_version
      ? { expert: {
        id: String(row.expert_id), name: row.expert_name, version: row.expert_version,
        ...(row.expert_access_source ? { source: row.expert_access_source } : {}),
      } } : {}),
    status: row.status,
    ...(row.feedback ? { feedback: row.feedback } : {}),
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

// Keep the lookup key and projected fields aligned for portable writes.
const businessRows = {
  messages: {
    key: 'message_id', fields: ['role', 'body', 'reply_to_turn_id', 'message_seq', 'created_at'],
  },
  turns: {
    key: 'turn_id', fields: ['user_message_id', 'model_id', 'expert_id', 'expert_name', 'expert_version', 'expert_access_source',
      'expert_availability_generation', 'status', 'feedback', 'error_code', 'execution_outcome'],
  },
  scheduled_tasks: {
    key: 'id', fields: ['workspace_id', 'owner_id', 'conversation_id', 'name', 'prompt', 'frequency',
      'time_zone', 'start_at', 'status', 'next_run_at'],
  },
} as const

export function rowColumns(table: keyof typeof businessRows, prefix: '' | 'm.' | 't.' = '') {
  const { key, fields } = businessRows[table]
  return [key, ...fields].map(field => prefix + field).join(', ')
}

// MySQL has no RETURNING, so read the saved row by its unique key in the same transaction.
export async function writeByBusinessId<T extends Record<string, unknown>>(
  tx: Transaction, table: keyof typeof businessRows, sql: string, values: [string, ...unknown[]],
): Promise<T> {
  const columns = rowColumns(table)
  if (tx.engine !== 'mysql') return requiredRow(await tx.rows<T>(`${sql} RETURNING ${columns}`, values))
  await tx.run(sql, values)
  const key = businessRows[table].key
  const parameter = key === 'id' ? 'CAST($1 AS BIGINT)' : '$1'
  return requiredRow(await tx.rows<T>(`SELECT ${columns} FROM ${table} WHERE ${key} = ${parameter}`, [values[0]]))
}

export async function messageFiles(tx: Transaction, messageIds: string[]): Promise<Map<string, FileRef[]>> {
  const refs = new Map<string, FileRef[]>()
  if (!messageIds.length) return refs
  const keys = messageIds.map((_, i) => `$${i + 1}`).join(', ')
  const rows = await tx.rows<{ message_id: string; file_id: string | null; library_version_id: string | number | null; kind: FileRef['kind'] }>(`
    SELECT message_id, kind, file_id, library_version_id FROM message_files WHERE message_id IN (${keys}) ORDER BY position
  `, messageIds)
  for (const { message_id, file_id, library_version_id, kind } of rows) {
    const id = kind === 'library-version' ? library_version_id : file_id
    if (id === null) throw new Error('Expected stored message file reference')
    refs.set(message_id, [...(refs.get(message_id) ?? []), { kind, id: String(id) }])
  }
  return refs
}

export const visiblePredicate = `
  c.workspace_id = $1 AND c.owner_id = $2
  AND EXISTS (
    SELECT 1 FROM workspace_memberships w JOIN users u ON u.user_id = w.user_id AND u.active
      WHERE w.workspace_id = c.workspace_id AND w.user_id = c.owner_id AND w.active
  )
  AND project.removed_at IS NULL
  AND project.owner_user_id = c.owner_id
  AND (c.library_space_id IS NULL OR EXISTS (
    SELECT 1 FROM library_space_memberships membership
    JOIN library_spaces space ON (space.workspace_id, space.id) = (membership.workspace_id, membership.space_id)
    WHERE space.workspace_id = c.workspace_id AND space.id = c.library_space_id AND space.archived_at IS NULL
      AND membership.user_id = c.owner_id AND membership.active
  ))
`

export const conversationColumns = `c.id, c.workspace_id, c.owner_id, c.project_id, project.name AS project_name, c.removed_project_id,
  CASE WHEN project.personal_owner_id IS NULL THEN 'project' ELSE 'personal' END AS project_kind,
  c.library_space_id, c.title, c.provider_id, c.model_id, c.default_expert_id, c.last_activity_at,
  c.last_event_seq, c.events_pruned_through_seq, s.pinned_at, s.archived_at`
export const conversationJoins = `
  JOIN projects project ON (project.workspace_id, project.id) = (c.workspace_id, c.project_id)
  LEFT JOIN conversation_user_states s
    ON (s.workspace_id, s.conversation_id, s.user_id) = (c.workspace_id, c.id, c.owner_id)
`

export async function resolveConversationReference(tx: Transaction, actor: Actor, reference: string): Promise<string> {
  if (conversationIdSchema.safeParse(reference).success) return reference
  if (!idSchema.safeParse(reference).success) throw new StoreError('NOT_FOUND', 404)
  const [row] = await tx.rows<{ id: string | number }>(`
    SELECT c.id FROM conversations c ${conversationJoins}
    JOIN conversation_legacy_ids legacy ON (legacy.workspace_id, legacy.conversation_id) = (c.workspace_id, c.id)
    WHERE ${visiblePredicate} AND legacy.legacy_conversation_id = $3
  `, [actor.workspaceId, actor.userId, reference.toLowerCase()])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  return String(row.id)
}

export async function visibleConversation(
  tx: Transaction,
  actor: Actor,
  id: string,
  lock: 'read' | 'write' = 'read',
): Promise<ConversationRow> {
  const rowLock = lock === 'write' ? 'FOR UPDATE OF c' : 'FOR SHARE OF c'
  const [row] = await tx.rows<ConversationRow>(`
    SELECT ${conversationColumns}
    FROM conversations c ${conversationJoins}
    WHERE ${visiblePredicate} AND c.id = CAST($3 AS BIGINT)
    ${rowLock}
  `, [actor.workspaceId, actor.userId, id])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  return row
}

// New bindings lock the owned project. Existing chats already hold a conversation row lock.
export async function lockActiveProject(tx: Transaction, actor: Actor, id: string): Promise<void> {
  const rows = await tx.rows(`SELECT 1 FROM projects WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)
    AND owner_user_id = $3 AND removed_at IS NULL FOR SHARE`, [actor.workspaceId, id, actor.userId])
  if (!rows.length) throw new StoreError('FORBIDDEN', 403)
}

export async function checkAccess(tx: Transaction, actor: Actor, projectId: string | null, librarySpaceId?: string | null): Promise<void> {
  const member = await tx.rows(`
    SELECT 1 FROM workspace_memberships w JOIN users u ON u.user_id = w.user_id AND u.active
    WHERE w.workspace_id = $1 AND w.user_id = $2 AND w.active
    FOR SHARE
  `, [actor.workspaceId, actor.userId])
  if (member.length === 0) throw new StoreError('FORBIDDEN', 403)
  if (projectId !== null) {
    // Callers can already hold a conversation lock. Removal locks the project first.
    const project = await tx.rows(`
      SELECT 1 FROM projects
      WHERE workspace_id = $1 AND owner_user_id = $2 AND id = CAST($3 AS BIGINT) AND removed_at IS NULL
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
  const seq = await incrementSequence(tx, ids.workspaceId, ids.conversationId, 'last_event_seq')
  await tx.rows(`
    INSERT INTO conversation_events (workspace_id, conversation_id, seq, turn_id, type, payload)
    VALUES ($1, $2, $3, $4, $5, $6)
  `, [ids.workspaceId, ids.conversationId, seq, ids.turnId, type, JSON.stringify(data)])
}

export async function nextMessageSequence(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
): Promise<number> {
  return incrementSequence(tx, workspaceId, conversationId, 'last_message_seq')
}

async function incrementSequence(
  tx: Transaction, workspaceId: string, conversationId: string, column: 'last_message_seq' | 'last_event_seq',
): Promise<number> {
  const values = [workspaceId, conversationId]
  const where = 'WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)'
  const update = `UPDATE conversations SET ${column} = ${column} + 1 ${where}`
  if (tx.engine === 'mysql') await tx.rows(update, values)
  const read = tx.engine === 'mysql'
    ? `SELECT ${column} AS seq FROM conversations ${where}`
    : `${update} RETURNING ${column} AS seq`
  return requiredRow(await tx.rows<{ seq: number }>(read, values)).seq
}
