import { randomUUID } from 'node:crypto'
import type { FileRef, Turn } from '@agent-server/protocol'
import type { Database, Transaction } from './database.js'
import { authorizedVersion } from './library-catalog.js'
import { resolveExpert } from './experts.js'
import type { ExpertCapabilityRef } from '../../modules/experts/application/capabilities.js'
import {
  activeTurnPredicate, appendEvent, checkAccess, fileRefsQuery, message, nextMessageSequence, requiredRow,
  StoreError, turn, visibleConversation,
} from './model.js'
import type { Actor, ConversationRow, Execution, MessageRow, TurnRow } from './model.js'
import type { LibraryInput } from '../../modules/turns/ports/turn-repository.js'

type JobIds = Pick<Execution, 'workspaceId' | 'conversationId' | 'turnId'>
type WorkingStatus = 'running' | 'stopping'
type TerminalStatus = 'completed' | 'stopped' | 'failed'
type Outcome = 'known' | 'unknown'
type JobState = 'queued' | 'claimed' | 'dispatched' | 'closed'
type JobRow = TurnRow & { state: JobState }

async function activeJob(tx: Transaction, job: Execution) {
  const [scope] = await tx.rows<Pick<ConversationRow, 'project_id' | 'library_space_id'>>(`
    SELECT project_id, library_space_id FROM conversations
    WHERE workspace_id = $1 AND id = $2 AND owner_id = $3 FOR UPDATE
  `, [job.workspaceId, job.conversationId, job.userId])
  if (!scope) return
  const [row] = await tx.rows<JobRow>(`
    SELECT t.*, j.state FROM turns t JOIN execution_jobs j ON j.turn_id = t.id
    WHERE (t.id, t.workspace_id, t.conversation_id) = ($1, $2, $3)
      AND j.lease_owner = $4 AND j.lease_version = $5 AND j.lease_until > clock_timestamp()
      AND j.state IN ('claimed', 'dispatched') AND t.${activeTurnPredicate}
    FOR UPDATE OF j
  `, [job.turnId, job.workspaceId, job.conversationId, job.workerId, job.leaseVersion])
  return row && { ...row, ...scope }
}

async function authorizeJob(tx: Transaction, job: Execution, state: 'claimed' | 'dispatched') {
  const row = await activeJob(tx, job)
  if (!row || row.state !== state || (state === 'claimed' && row.status !== 'running')) {
    throw new StoreError('LEASE_LOST', 409)
  }
  await checkAccess(tx, job, row.project_id, row.library_space_id)
  return row
}

async function resolveTurnExpert(tx: Transaction, job: Execution, row: TurnRow) {
  if (!row.expert_id) return null
  const expert = await resolveExpert(tx, job, row.expert_id, row.expert_version ?? undefined)
  if (!expert) throw new StoreError('EXPERT_UNAVAILABLE', 422)
  return expert
}

async function terminal(
  tx: Transaction,
  ids: JobIds,
  status: TerminalStatus,
  errorCode: string | null,
  outcome: Outcome,
): Promise<Turn> {
  const row = requiredRow(await tx.rows<TurnRow>(`
    UPDATE turns SET status = $2, finished_at = clock_timestamp(), error_code = $3, execution_outcome = $4
    WHERE id = $1 RETURNING *
  `, [ids.turnId, status, errorCode, outcome]))
  await tx.rows(`
    UPDATE execution_jobs SET state = 'closed', closed_at = clock_timestamp(), lease_owner = NULL, lease_until = NULL
    WHERE turn_id = $1
  `, [ids.turnId])
  await tx.rows('UPDATE conversations SET last_activity_at = clock_timestamp() WHERE id = $1', [ids.conversationId])
  const complete = turn(row)
  await appendEvent(tx, ids, 'turn.finished', { turn: complete })
  return complete
}

type ClaimRow = {
  workspace_id: string
  conversation_id: string
  turn_id: string
  status: Turn['status']
  state: JobState
  owner_id: string
  library_space_id: string | null
  has_library_history: boolean
  has_expert_history: boolean
  expert_id: string | null
  expert_resources: ExpertCapabilityRef[] | null
  user_message_id: string
  body: string
  file_refs: FileRef[] | null
  previous_library_inputs: LibraryInput[] | null
  provider_thread_id: string | null
  provider_turn_id: string | null
}

async function claimAvailable(tx: Transaction, workerId: string, leaseMs: number): Promise<Execution | null> {
  const [candidate] = await tx.rows<ClaimRow>(`
    SELECT j.workspace_id, j.conversation_id, j.turn_id, j.state, c.owner_id, c.library_space_id,
      t.status, t.user_message_id, t.expert_id, t.expert_resources, m.body, p.provider_thread_id, ref.provider_turn_id,
      ${fileRefsQuery} AS file_refs,
      EXISTS (
        SELECT 1 FROM turns previous JOIN execution_jobs dispatched ON dispatched.turn_id = previous.id
        WHERE previous.conversation_id = c.id AND previous.id <> t.id
          AND previous.expert_id IS NOT NULL AND dispatched.dispatch_started_at IS NOT NULL
      ) AS has_expert_history,
      EXISTS (SELECT 1 FROM message_files f WHERE f.conversation_id = c.id AND f.library_version_id IS NOT NULL) AS has_library_history,
      (SELECT jsonb_agg(jsonb_build_object('versionId', i.version_id, 'characters', i.characters, 'digest', i.digest) ORDER BY i.position)
        FROM turn_library_inputs i WHERE i.turn_id = t.retry_of_turn_id) AS previous_library_inputs
    FROM execution_jobs j
    JOIN conversations c ON c.id = j.conversation_id
    JOIN turns t ON t.id = j.turn_id
    JOIN messages m ON m.id = t.user_message_id
    LEFT JOIN provider_threads p ON p.conversation_id = c.id
    LEFT JOIN provider_turn_refs ref ON ref.turn_id = t.id
    WHERE (j.state = 'queued' AND t.status IN ('queued', 'running'))
       OR (j.state = 'dispatched' AND j.lease_until <= clock_timestamp() AND t.status IN ('running', 'stopping'))
    ORDER BY j.created_at, j.turn_id LIMIT 1 FOR UPDATE OF c SKIP LOCKED
  `)
  if (!candidate) return null
  const [lease] = await tx.rows<{ lease_version: number }>(`
    UPDATE execution_jobs SET state = CASE WHEN state = 'queued' THEN 'claimed' ELSE state END,
      lease_owner = $2, lease_version = lease_version + 1,
      lease_until = clock_timestamp() + $3 * interval '1 millisecond'
    WHERE turn_id = $1 AND state = $4 AND (state = 'queued' OR lease_until <= clock_timestamp())
    RETURNING lease_version
  `, [candidate.turn_id, workerId, leaseMs, candidate.state])
  if (!lease) return null
  const job = {
    workspaceId: candidate.workspace_id, userId: candidate.owner_id,
    librarySpaceId: candidate.library_space_id, previousLibraryInputs: candidate.previous_library_inputs ?? undefined,
    hasLibraryHistory: candidate.has_library_history,
    conversationId: candidate.conversation_id, turnId: candidate.turn_id, userMessageId: candidate.user_message_id,
    expertId: candidate.expert_id, hasExpertHistory: candidate.has_expert_history,
    expertResources: candidate.expert_resources ?? undefined,
    text: candidate.body, fileRefs: candidate.file_refs ?? [],
    threadId: candidate.provider_thread_id, workerId, leaseVersion: lease.lease_version,
    ...(candidate.state === 'dispatched' ? { recovery: { providerTurnId: candidate.provider_turn_id } } : {}),
  }
  if (candidate.status === 'queued') {
    const running = requiredRow(await tx.rows<TurnRow>(`
      UPDATE turns SET status = 'running', started_at = clock_timestamp() WHERE id = $1 RETURNING *
    `, [job.turnId]))
    await appendEvent(tx, job, 'turn.started', { turn: turn(running) })
  }
  return job
}

export class ExecutionJobs {
  constructor(private readonly database: Database) {}

  claim(workerId: string, leaseMs: number): Promise<Execution | null> {
    return this.database.transaction((tx) => claimAvailable(tx, workerId, leaseMs))
  }

  authorizeExecution(job: Execution) {
    return this.database.transaction(async (tx) => {
      const row = await authorizeJob(tx, job, job.recovery ? 'dispatched' : 'claimed')
      return job.recovery ? null : resolveTurnExpert(tx, job, row)
    })
  }

  renew(job: Execution, leaseMs: number): Promise<WorkingStatus | null> {
    return this.database.transaction(async (tx) => {
      const [row] = await tx.rows<{ status: WorkingStatus }>(`
        UPDATE execution_jobs j
        SET lease_until = clock_timestamp() + $5 * interval '1 millisecond'
        FROM turns t
        WHERE t.id = j.turn_id AND (j.turn_id, j.workspace_id, j.conversation_id) = ($1, $2, $3)
          AND j.lease_owner = $4 AND j.lease_version = $6 AND j.lease_until > clock_timestamp()
          AND j.state IN ('claimed', 'dispatched') AND t.status IN ('running', 'stopping')
        RETURNING t.status
      `, [job.turnId, job.workspaceId, job.conversationId, job.workerId, leaseMs, job.leaseVersion])
      return row?.status ?? null
    })
  }

  recover(): Promise<void> {
    return this.database.transaction(async (tx) => {
      const expired = await tx.rows<{ turn_id: string }>(`
        SELECT j.turn_id
        FROM execution_jobs j JOIN conversations c ON c.id = j.conversation_id
        WHERE j.state = 'claimed' AND j.lease_until <= clock_timestamp()
        ORDER BY j.lease_until, j.turn_id LIMIT 100 FOR UPDATE OF c SKIP LOCKED
      `)
      for (const { turn_id } of expired) {
        await tx.rows(`
          UPDATE execution_jobs SET state = 'queued', lease_owner = NULL, lease_until = NULL
          WHERE turn_id = $1 AND state = 'claimed' AND lease_until <= clock_timestamp()
        `, [turn_id])
      }
    })
  }

  beginDispatch(job: Execution, libraryInputs: readonly LibraryInput[] = [], expertResources: readonly ExpertCapabilityRef[] = []): Promise<void> {
    return this.database.transaction(async (tx) => {
      const row = await authorizeJob(tx, job, 'claimed')
      const threads = await tx.rows(
        'SELECT 1 FROM provider_threads WHERE workspace_id = $1 AND conversation_id = $2',
        [job.workspaceId, job.conversationId],
      )
      if (threads.length === 0) throw new StoreError('PROVIDER_THREAD_UNBOUND', 409)
      for (const [position, input] of libraryInputs.entries()) {
        const { version } = await authorizedVersion(tx, job, input.versionId, row.library_space_id)
        if (!version.can_read) throw new StoreError('ATTACHMENT_NOT_READY', 422)
        await tx.rows(`
          INSERT INTO turn_library_inputs (workspace_id, conversation_id, turn_id, position, version_id, characters, digest)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
        `, [job.workspaceId, job.conversationId, job.turnId, position, input.versionId, input.characters, input.digest])
      }
      const expert = await resolveTurnExpert(tx, job, row)
      if (expert) {
        await tx.rows(`
          UPDATE turns SET expert_name = $2, expert_version = $3, expert_resources = $4::jsonb WHERE id = $1
        `, [job.turnId, expert.name, expert.version, JSON.stringify(expertResources)])
      }
      await tx.rows(`
        UPDATE execution_jobs SET state = 'dispatched', dispatch_started_at = clock_timestamp()
        WHERE turn_id = $1
      `, [job.turnId])
    })
  }

  bindThread(job: Execution, threadId: string): Promise<void> {
    return this.database.transaction(async (tx) => {
      await authorizeJob(tx, job, 'claimed')
      const written = await tx.rows(`
        INSERT INTO provider_threads (workspace_id, conversation_id, provider_id, runtime_scope_id, provider_thread_id)
        VALUES ($1, $2, 'codex', $1, $3)
        ON CONFLICT (conversation_id) DO UPDATE SET provider_thread_id = EXCLUDED.provider_thread_id
          WHERE provider_threads.provider_thread_id = EXCLUDED.provider_thread_id
        RETURNING conversation_id
      `, [job.workspaceId, job.conversationId, threadId])
      if (written.length === 0) throw new StoreError('PROVIDER_THREAD_CONFLICT', 409)
    })
  }

  bindTurn(job: Execution, providerTurnId: string): Promise<void> {
    return this.database.transaction(async (tx) => {
      const row = await activeJob(tx, job)
      if (!row || row.state !== 'dispatched') throw new StoreError('LEASE_LOST', 409)
      const written = await tx.rows(`
        INSERT INTO provider_turn_refs (workspace_id, conversation_id, turn_id, provider_turn_id)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (turn_id) DO UPDATE SET provider_turn_id = EXCLUDED.provider_turn_id
          WHERE provider_turn_refs.provider_turn_id = EXCLUDED.provider_turn_id
        RETURNING turn_id
      `, [job.workspaceId, job.conversationId, job.turnId, providerTurnId])
      if (written.length === 0) throw new StoreError('PROVIDER_TURN_CONFLICT', 409)
    })
  }

  finish(job: Execution, status: TerminalStatus, errorCode?: string, outcome: Outcome = 'known'): Promise<void> {
    return this.database.transaction(async (tx) => {
      const row = await activeJob(tx, job)
      if (row) await terminal(tx, job, status, errorCode ?? null, outcome)
    })
  }

  stop(actor: Actor, id: string, turnId: string): Promise<Turn> {
    return this.database.transaction(async (tx) => {
      await visibleConversation(tx, actor, id, 'write')
      const [row] = await tx.rows<JobRow>(`
        SELECT t.*, j.state FROM turns t JOIN execution_jobs j ON j.turn_id = t.id
        WHERE t.conversation_id = $1 AND t.id = $2
      `, [id, turnId])
      if (!row) throw new StoreError('NOT_FOUND', 404)
      if (row.status !== 'queued' && row.status !== 'running') return turn(row)
      const ids = { workspaceId: actor.workspaceId, conversationId: id, turnId }
      if (row.state !== 'dispatched') {
        await tx.rows('UPDATE turns SET stop_requested_at = clock_timestamp() WHERE id = $1', [turnId])
        return terminal(tx, ids, 'stopped', null, 'known')
      }
      const stopping = requiredRow(await tx.rows<TurnRow>(`
        UPDATE turns SET status = 'stopping', stop_requested_at = clock_timestamp()
        WHERE id = $1 RETURNING *
      `, [turnId]))
      await appendEvent(tx, ids, 'turn.stopping', { turn: turn(stopping) })
      return turn(stopping)
    })
  }

  delta(job: Execution, text: string): Promise<void> {
    return text ? this.updateReply(job, text, 'append') : Promise.resolve()
  }

  replace(job: Execution, text: string): Promise<void> {
    return this.updateReply(job, text, 'replace')
  }

  private updateReply(job: Execution, text: string, mode: 'append' | 'replace'): Promise<void> {
    return this.database.transaction(async (tx) => {
      const active = await activeJob(tx, job)
      if (!active || active.state !== 'dispatched') return
      const [previous] = await tx.rows<MessageRow>('SELECT * FROM messages WHERE reply_to_turn_id = $1', [job.turnId])
      if (mode === 'replace' && text === (previous?.body ?? '')) return
      const reply = previous
        ? requiredRow(await tx.rows<MessageRow>('UPDATE messages SET body = $2 WHERE id = $1 RETURNING *', [
          previous.id, mode === 'append' ? previous.body + text : text,
        ]))
        : requiredRow(await tx.rows<MessageRow>(`
          INSERT INTO messages (id, workspace_id, conversation_id, message_seq, role, body, reply_to_turn_id)
          VALUES ($1, $2, $3, $4, 'assistant', $5, $6) RETURNING *
        `, [
          randomUUID(), job.workspaceId, job.conversationId,
          await nextMessageSequence(tx, job.workspaceId, job.conversationId), text, job.turnId,
        ]))
      const recorded = message(reply)
      if (mode === 'append') {
        const { id: messageId, sequence, createdAt } = recorded
        await appendEvent(tx, job, 'message.delta', { messageId, text, sequence, createdAt })
      } else {
        await appendEvent(tx, job, 'message.updated', { message: recorded })
      }
    })
  }
}
