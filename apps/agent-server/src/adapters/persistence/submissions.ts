import { randomUUID } from 'node:crypto'
import { conversationTitleLimit } from '@agent-server/protocol'
import type { ContinueInput, FileRef, Message, NewConversationInput, Submission } from '@agent-server/protocol'
import type { Database, Transaction } from './database.js'
import { createConversation } from './create-conversation.js'
import type { ExpertCapabilityRef } from '../../modules/experts/application/capabilities.js'
import { resolveExpert } from './experts.js'
import { claimRequest, recordRequest, requestKey } from './idempotency.js'
import { authorizedVersion } from './library-catalog.js'
import { resolveLibraryReference } from './library-identity.js'
import { activeTurnPredicate, appendEvent, checkAccess, lockActiveProject, message, nextMessageSequence, resolveConversationReference, rowColumns, writeByBusinessId, StoreError, turn, visibleConversation } from './model.js'
import type { Actor, MessageRow, TurnRow } from './model.js'
import { ensurePersonalProject } from './personal-project.js'

type SubmissionInput = NewConversationInput | ContinueInput

async function canonicalFileReferences(tx: Transaction, actor: Actor, refs: FileRef[], spaceId: string | null): Promise<FileRef[]> {
  const canonical: FileRef[] = []
  for (const ref of refs) {
    if (ref.kind !== 'library-version') {
      if (spaceId) throw new StoreError('INVALID_INPUT', 400)
      canonical.push(ref)
      continue
    }
    const { version } = await authorizedVersion(tx, actor, ref.id, spaceId)
    if (!version.can_read) throw new StoreError('ATTACHMENT_NOT_READY', 422)
    canonical.push({ kind: ref.kind, id: version.id })
  }
  return canonical
}

async function addUserMessage(
  tx: Transaction,
  actor: Actor,
  id: string,
  input: { text: string; fileRefs?: FileRef[] },
): Promise<Message> {
  const messageId = randomUUID()
  const sequence = await nextMessageSequence(tx, actor.workspaceId, id)
  const row = await writeByBusinessId<MessageRow>(tx, 'messages', `
    INSERT INTO messages (message_id, workspace_id, conversation_id, message_seq, role, body)
    VALUES ($1, $2, $3, $4, 'user', $5)
  `, [messageId, actor.workspaceId, id, sequence, input.text])
  for (const [position, { kind, id: fileId }] of (input.fileRefs ?? []).entries()) {
    await tx.rows(`
      INSERT INTO message_files (workspace_id, conversation_id, message_id, position, kind, file_id, library_version_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
    `, [actor.workspaceId, id, messageId, position, kind,
      kind === 'library-version' ? null : fileId, kind === 'library-version' ? fileId : null])
  }
  return message({ ...row, file_refs: input.fileRefs ?? null })
}

async function retrySource(tx: Transaction, id: string, retryId: string) {
  const [latest] = await tx.rows<TurnRow & { expert_resources: ExpertCapabilityRef[] | null; attempt: number }>(`
    SELECT ${rowColumns('turns', 't.')}, t.expert_resources, t.attempt
    FROM turns t JOIN messages m ON m.message_id = t.user_message_id
    WHERE t.conversation_id = CAST($1 AS BIGINT) ORDER BY m.message_seq DESC, t.attempt DESC LIMIT 1
  `, [id])
  if (!latest || latest.turn_id !== retryId || latest.status !== 'failed') throw new StoreError('INVALID_RETRY', 409)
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
  return database.transaction((tx) => submitInTransaction(tx, actor, key, input, requestedId, validate))
}

export async function submitInTransaction(
  tx: Transaction,
  actor: Actor,
  key: string | undefined,
  input: SubmissionInput,
  requestedId?: string,
  validate?: () => Promise<void>,
): Promise<Submission> {
  const first = 'providerId' in input ? input : null
  const retryId = 'retryOfTurnId' in input ? input.retryOfTurnId : null
  const selectedModelId = 'text' in input ? input.modelId : undefined
  const operation = first ? 'create' : retryId ? 'retry' : 'continue'
  const scopeId = requestedId ?? actor.workspaceId
  if (Boolean(first) === Boolean(requestedId)) throw new StoreError('INVALID_INPUT', 400)

  if (first?.projectId) await lockActiveProject(tx, actor, first.projectId)
  const existing = requestedId ? await visibleConversation(tx, actor, requestedId, 'write') : null
  if (existing && existing.removed_project_id !== null) {
    throw new StoreError('PROJECT_CHAT_READ_ONLY', 409)
  }
  const librarySpaceId = existing?.library_space_id != null ? String(existing.library_space_id)
    : first?.librarySpaceId ? await resolveLibraryReference(tx, actor.workspaceId, 'space', first.librarySpaceId) : null
  await checkAccess(tx, actor, existing ? String(existing.project_id) : first?.projectId ?? null, librarySpaceId)

  const identity = key === undefined ? undefined : requestKey(actor, scopeId, operation, key)
  if (identity) {
    const replay = await claimRequest<Submission>(tx, identity, input)
    if (replay) {
      // A delayed retry of a creation request must not recreate a deleted chat.
      if (!first) return replay
      const conversationId = await resolveConversationReference(tx, actor, replay.conversationId)
      await visibleConversation(tx, actor, conversationId)
      return { ...replay, conversationId }
    }
  }
  const fileRefs = 'text' in input && input.fileRefs
    ? await canonicalFileReferences(tx, actor, input.fileRefs, librarySpaceId) : undefined
  await validate?.()

  if (requestedId) {
    const [active] = await tx.rows<{ turn_id: string }>(`
      SELECT turn_id FROM turns WHERE conversation_id = CAST($1 AS BIGINT) AND ${activeTurnPredicate}
    `, [requestedId])
    if (active) throw new StoreError('TURN_ACTIVE', 409, active.turn_id)
  }

  const previous = retryId === null ? null : await retrySource(tx, requestedId!, retryId)
  const override = 'expertOverrideId' in input ? input.expertOverrideId : undefined
  const expertId = previous ? previous.expert_id
    : override === undefined ? first?.defaultExpertId ?? existing?.default_expert_id : override
  const expert = expertId ? await resolveExpert(tx, actor, String(expertId), previous?.expert_version ?? undefined) : null
  if (expertId && !expert) throw new StoreError('EXPERT_UNAVAILABLE', 422)

  const conversationId = first ? await createConversation(
    tx, actor, first.projectId ?? await ensurePersonalProject(tx, actor),
    [...first.text.trim().replace(/\s+/gu, ' ')].slice(0, conversationTitleLimit).join(''),
    { defaultExpertId: expert?.id, librarySpaceId },
  ) : requestedId!
  const userMessage = 'text' in input ? await addUserMessage(tx, actor, conversationId, { text: input.text, fileRefs }) : null
  const messageId = userMessage?.id ?? previous?.user_message_id
  if (messageId === undefined) throw new StoreError('INVALID_INPUT', 400)

  const modelId = previous ? previous.model_id : selectedModelId ?? existing?.model_id ?? null
  const turnId = randomUUID()
  const queued = await writeByBusinessId<TurnRow>(tx, 'turns', `
    INSERT INTO turns (
      turn_id, workspace_id, conversation_id, user_message_id, retry_of_turn_id,
      expert_id, expert_name, expert_version, expert_access_source, expert_availability_generation,
      expert_resources, status, attempt, model_id
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, 'queued', $12, $13)
  `, [
    turnId, actor.workspaceId, conversationId, messageId, retryId, expert?.id ?? null, expert?.name ?? null,
    expert?.version ?? null, expert?.source ?? null, expert?.availabilityGeneration ?? 0,
    previous?.expert_resources ? JSON.stringify(previous.expert_resources) : null, (previous?.attempt ?? 0) + 1, modelId,
  ])
  await tx.rows(`
    INSERT INTO execution_jobs (workspace_id, conversation_id, turn_id) VALUES ($1, $2, $3)
  `, [actor.workspaceId, conversationId, turnId])
  const ids = { workspaceId: actor.workspaceId, conversationId, turnId }
  if (userMessage) await appendEvent(tx, ids, 'message.updated', { message: userMessage })
  await appendEvent(tx, ids, 'turn.queued', {
    turn: turn(queued), ...(selectedModelId ? { conversationModelId: selectedModelId } : {}),
  })
  await tx.rows(`
    UPDATE conversations SET last_activity_at = clock_timestamp(), model_id = COALESCE($2, model_id) WHERE id = CAST($1 AS BIGINT)
  `, [conversationId, selectedModelId ?? null])
  const result = { conversationId, messageId, turnId }
  if (identity) await recordRequest(tx, identity, result)
  return result
}
