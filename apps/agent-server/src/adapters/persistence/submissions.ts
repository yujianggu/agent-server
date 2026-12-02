import { createHash, randomUUID } from 'node:crypto'
import type { ContinueInput, FileRef, Message, NewConversationInput, Submission } from '@agent-server/protocol'
import type { Database, Transaction } from './database.js'
import { activeTurnPredicate, appendEvent, checkAccess, message, nextMessageSequence, requiredRow, StoreError, turn, visibleConversation } from './model.js'
import type { Actor, MessageRow, TurnRow } from './model.js'

type SubmissionInput = NewConversationInput | ContinueInput

function requestHash(input: SubmissionInput): string {
  const normalized = JSON.stringify(input, (_key, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
  })
  return createHash('sha256').update(normalized).digest('hex')
}

async function addUserMessage(
  tx: Transaction,
  actor: Actor,
  id: string,
  input: { text: string; fileRefs?: FileRef[] },
): Promise<Message> {
  const messageId = randomUUID()
  const sequence = await nextMessageSequence(tx, actor.workspaceId, id)
  const row = requiredRow(await tx.rows<MessageRow>(`
    INSERT INTO messages (id, workspace_id, conversation_id, message_seq, role, body)
    VALUES ($1, $2, $3, $4, 'user', $5) RETURNING *
  `, [messageId, actor.workspaceId, id, sequence, input.text]))
  for (const [position, { kind, id: fileId }] of (input.fileRefs ?? []).entries()) {
    await tx.rows(`
      INSERT INTO message_files (workspace_id, conversation_id, message_id, position, kind, file_id)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [actor.workspaceId, id, messageId, position, kind, fileId])
  }
  return message({ ...row, file_refs: input.fileRefs ?? null })
}

async function retrySource(tx: Transaction, id: string, retryId: string) {
  const [latest] = await tx.rows<TurnRow & { expert_id: string | null; attempt: number }>(`
    SELECT t.* FROM turns t JOIN messages m ON m.id = t.user_message_id
    WHERE t.conversation_id = $1 ORDER BY m.message_seq DESC, t.attempt DESC LIMIT 1
  `, [id])
  if (!latest || latest.id !== retryId || latest.status !== 'failed') throw new StoreError('INVALID_RETRY', 409)
  return latest
}

export function submit(
  database: Database,
  actor: Actor,
  key: string,
  input: SubmissionInput,
  requestedId?: string,
  validate?: () => Promise<void>,
): Promise<Submission> {
  const first = 'providerId' in input ? input : null
  const retryId = 'retryOfTurnId' in input ? input.retryOfTurnId : null
  const operation = first ? 'create' : retryId ? 'retry' : 'continue'
  const scopeId = requestedId ?? actor.workspaceId
  if (Boolean(first) === Boolean(requestedId)) throw new StoreError('INVALID_INPUT', 400)

  return database.transaction(async (tx) => {
    const existing = requestedId ? await visibleConversation(tx, actor, requestedId, 'write') : null
    await checkAccess(tx, actor, existing?.project_id ?? first?.projectId ?? null)

    const hash = requestHash(input)
    const claim = await tx.rows(`
      INSERT INTO idempotency_requests (workspace_id, user_id, scope_id, operation, key, payload_hash)
      VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING key
    `, [actor.workspaceId, actor.userId, scopeId, operation, key, hash])
    if (claim.length === 0) {
      const [previous] = await tx.rows<{ payload_hash: string; result: Submission | null }>(`
        SELECT payload_hash, result FROM idempotency_requests
        WHERE (workspace_id, user_id, scope_id, operation, key) = ($1, $2, $3, $4, $5)
      `, [actor.workspaceId, actor.userId, scopeId, operation, key])
      if (!previous || previous.payload_hash !== hash) throw new StoreError('IDEMPOTENCY_CONFLICT', 409)
      if (!previous.result) throw new Error('Expected committed idempotency result')
      return previous.result
    }
    await validate?.()

    const conversationId = requestedId ?? randomUUID()
    if (first) {
      const title = [...first.text.trim().replace(/\s+/gu, ' ')].slice(0, 80).join('')
      await tx.rows(`
        INSERT INTO conversations (id, workspace_id, owner_id, project_id, title, provider_id, default_expert_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [
        conversationId, actor.workspaceId, actor.userId, first.projectId ?? null, title,
        first.providerId, first.defaultExpertId ?? null,
      ])
    } else {
      const [active] = await tx.rows<{ id: string }>(`
        SELECT id FROM turns WHERE conversation_id = $1 AND ${activeTurnPredicate}
      `, [conversationId])
      if (active) throw new StoreError('TURN_ACTIVE', 409, active.id)
    }

    const previous = retryId === null ? null : await retrySource(tx, conversationId, retryId)
    const userMessage = 'text' in input ? await addUserMessage(tx, actor, conversationId, input) : null
    const messageId = userMessage?.id ?? previous?.user_message_id
    if (messageId === undefined) throw new StoreError('INVALID_INPUT', 400)
    const expertId = previous?.expert_id ?? ('expertOverrideId' in input ? input.expertOverrideId : undefined)
      ?? first?.defaultExpertId ?? existing?.default_expert_id ?? null
    const turnId = randomUUID()
    const queued = requiredRow(await tx.rows<TurnRow>(`
      INSERT INTO turns (id, workspace_id, conversation_id, user_message_id, retry_of_turn_id, expert_id, status, attempt)
      VALUES ($1, $2, $3, $4, $5, $6, 'queued', $7) RETURNING *
    `, [turnId, actor.workspaceId, conversationId, messageId, retryId, expertId, (previous?.attempt ?? 0) + 1]))
    await tx.rows(`
      INSERT INTO execution_jobs (workspace_id, conversation_id, turn_id) VALUES ($1, $2, $3)
    `, [actor.workspaceId, conversationId, turnId])
    const ids = { workspaceId: actor.workspaceId, conversationId, turnId }
    if (userMessage) await appendEvent(tx, ids, 'message.updated', { message: userMessage })
    await appendEvent(tx, ids, 'turn.queued', { turn: turn(queued) })
    await tx.rows('UPDATE conversations SET last_activity_at = clock_timestamp() WHERE id = $1', [conversationId])
    const result = { conversationId, messageId, turnId }
    await tx.rows(`
      UPDATE idempotency_requests SET result = $6
      WHERE (workspace_id, user_id, scope_id, operation, key) = ($1, $2, $3, $4, $5)
    `, [actor.workspaceId, actor.userId, scopeId, operation, key, JSON.stringify(result)])
    return result
  })
}
