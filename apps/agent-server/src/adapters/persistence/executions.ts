import { randomUUID } from 'node:crypto'
import { turnPluginNoticeSchema, type TurnPluginNotice, turnSkillNoticesSchema, type Turn, type TurnSkillNotice } from '@agent-server/protocol'
import type { Database, Transaction } from './database.js'
import { authorizedVersion } from './library-catalog.js'
import { resolveExpert } from './experts.js'
import type { ExpertCapabilityRef } from '../../modules/experts/application/capabilities.js'
import { currentResourceToken, systemResourceOwner } from '../../modules/managed-skills/resource-changes.js'
import { skillTokenCurrent } from '../../modules/managed-skills/skill-change-marker.js'
import { isMockProviderId } from '../../modules/turns/mock-provider-id.js'
import {
  activeTurnPredicate, appendEvent, checkAccess, messageFiles, message, nextMessageSequence, rowColumns, writeByBusinessId,
  StoreError, turn, visibleConversation,
} from './model.js'
import type { Actor, ConversationRow, Execution, MessageRow, TurnRow } from './model.js'
import type { LibraryInput } from '../../modules/turns/ports/turn-repository.js'

type JobIds = Pick<Execution, 'conversationId' | 'turnId'>
type WorkingStatus = 'running' | 'stopping'
type TerminalStatus = 'completed' | 'stopped' | 'failed'
type Outcome = 'known' | 'unknown'
type JobState = 'queued' | 'claimed' | 'dispatched' | 'closed'
type JobRow = TurnRow & { state: JobState }

async function activeJob(tx: Transaction, job: Execution) {
  const [scope] = await tx.rows<Pick<ConversationRow, 'project_id' | 'removed_project_id' | 'library_space_id'>>(`
    SELECT project_id, removed_project_id, library_space_id FROM conversations
    WHERE id = CAST($1 AS BIGINT) AND owner_id = $2 FOR UPDATE
  `, [job.conversationId, job.userId])
  if (!scope) return
  const [row] = await tx.rows<JobRow>(`
    SELECT ${rowColumns('turns', 't.')}, j.state FROM turns t JOIN execution_jobs j ON j.turn_id = t.turn_id
    WHERE (t.turn_id, t.conversation_id) = ($1, CAST($2 AS BIGINT))
      AND j.lease_owner = $3 AND j.lease_version = $4 AND j.lease_until > clock_timestamp()
      AND j.state IN ('claimed', 'dispatched') AND t.${activeTurnPredicate}
    FOR UPDATE OF j
  `, [job.turnId, job.conversationId, job.workerId, job.leaseVersion])
  return row && { ...row, ...scope }
}

async function authorizeJob(tx: Transaction, job: Execution, state: 'claimed' | 'dispatched') {
  const row = await activeJob(tx, job)
  if (!row || row.state !== state || (state === 'claimed' && row.status !== 'running')) {
    throw new StoreError('LEASE_LOST', 409)
  }
  if (row.removed_project_id !== null) throw new StoreError('PROJECT_CHAT_READ_ONLY', 409)
  if (String(row.project_id) !== job.projectId) throw new StoreError('FORBIDDEN', 403)
  await checkAccess(tx, job, job.projectId, row.library_space_id === null ? null : String(row.library_space_id))
  return row
}

async function resolveTurnExpert(tx: Transaction, job: Execution, row: TurnRow) {
  if (!row.expert_id) return null
  const expert = await resolveExpert(tx, job, String(row.expert_id), row.expert_version ?? undefined)
  if (!expert || expert.availabilityGeneration !== (row.expert_availability_generation ?? 0)) {
    throw new StoreError('EXPERT_UNAVAILABLE', 422)
  }
  return expert
}

async function terminal(
  tx: Transaction,
  ids: JobIds,
  status: TerminalStatus,
  errorCode: string | null,
  outcome: Outcome,
): Promise<Turn> {
  const row = await writeByBusinessId<TurnRow>(tx, 'turns', `
    UPDATE turns SET status = $2, finished_at = clock_timestamp(), error_code = $3, execution_outcome = $4
    WHERE turn_id = $1
  `, [ids.turnId, status, errorCode, outcome])
  await tx.rows(`
    UPDATE execution_jobs SET state = 'closed', closed_at = clock_timestamp(), lease_owner = NULL, lease_until = NULL
    WHERE turn_id = $1
  `, [ids.turnId])
  await tx.rows('UPDATE conversations SET last_activity_at = clock_timestamp() WHERE id = CAST($1 AS BIGINT)', [ids.conversationId])
  const complete = turn(row)
  await appendEvent(tx, ids, 'turn.finished', { turn: complete })
  return complete
}

type ClaimRow = {
  conversation_id: string | number
  turn_id: string
  status: Turn['status']
  state: JobState
  owner_id: string
  skill_change_token: string | null
  system_skill_change_token: string | null
  plugin_change_token: string | null
  system_plugin_change_token: string | null
  project_id: string | number
  username: string
  user_name: string
  project_name: string
  project_kind: Execution['projectKind']
  library_space_id: string | number | null
  has_library_history: boolean
  has_expert_history: boolean
  expert_id: string | number | null
  model_id: string | null
  expert_resources: ExpertCapabilityRef[] | null
  user_message_id: string
  body: string
  lease_version: number
  retry_of_turn_id: string | null
  provider_thread_id: string | null
  provider_turn_id: string | null
}

// Base every lease on the database clock, including across remote workers.
function leaseDeadline(tx: Transaction): string {
  if (tx.engine === 'mysql') return 'TIMESTAMPADD(MICROSECOND, $3 * 1000, UTC_TIMESTAMP(3))'
  if (tx.engine === 'sqlite') return 'clock_timestamp() + $3'
  return "clock_timestamp() + $3 * interval '1 millisecond'"
}

async function previousInputs(tx: Transaction, retryOf: string | null): Promise<LibraryInput[] | undefined> {
  if (!retryOf) return undefined
  const inputs = await tx.rows<Omit<LibraryInput, 'versionId'> & { versionId: string | number }>(`
    SELECT version_id AS "versionId", characters, digest FROM turn_library_inputs WHERE turn_id = $1 ORDER BY position
  `, [retryOf])
  return inputs.length ? inputs.map(input => ({ ...input, versionId: String(input.versionId) })) : undefined
}

async function nextCandidate(tx: Transaction) {
  const [candidate] = await tx.rows<ClaimRow>(`
    SELECT j.conversation_id, j.turn_id, j.state, c.owner_id, changes.change_token AS skill_change_token,
      shared_changes.change_token AS system_skill_change_token,
      plugins.change_token AS plugin_change_token, shared_plugins.change_token AS system_plugin_change_token,
      COALESCE(c.removed_project_id, c.project_id) AS project_id, c.library_space_id,
      u.username, u.display_name AS user_name, project.name AS project_name,
      CASE WHEN project.personal_owner_id IS NULL THEN 'project' ELSE 'personal' END AS project_kind,
      t.status, t.user_message_id, t.expert_id, t.expert_resources, t.model_id, m.body, p.provider_thread_id, ref.provider_turn_id,
      j.lease_version, t.retry_of_turn_id,
      EXISTS (
        SELECT 1 FROM turns previous JOIN execution_jobs dispatched ON dispatched.turn_id = previous.turn_id
        WHERE previous.conversation_id = c.id AND previous.turn_id <> t.turn_id
          AND previous.expert_id IS NOT NULL AND dispatched.dispatch_started_at IS NOT NULL
      ) AS has_expert_history,
      EXISTS (SELECT 1 FROM message_files f WHERE f.conversation_id = c.id AND f.library_version_id IS NOT NULL) AS has_library_history
    FROM execution_jobs j
    JOIN conversations c ON c.id = j.conversation_id
    JOIN users u ON u.user_id = c.owner_id
    LEFT JOIN user_resource_changes changes ON changes.user_id = c.owner_id AND changes.resource_type = 'skill'
    LEFT JOIN user_resource_changes shared_changes ON shared_changes.user_id = '${systemResourceOwner}' AND shared_changes.resource_type = 'skill'
    LEFT JOIN user_resource_changes plugins ON plugins.user_id = c.owner_id AND plugins.resource_type = 'plugin'
    LEFT JOIN user_resource_changes shared_plugins ON shared_plugins.user_id = '${systemResourceOwner}' AND shared_plugins.resource_type = 'plugin'
    JOIN projects project ON project.id = COALESCE(c.removed_project_id, c.project_id)
    JOIN turns t ON t.turn_id = j.turn_id
    JOIN messages m ON m.message_id = t.user_message_id
    LEFT JOIN provider_threads p ON p.conversation_id = c.id
    LEFT JOIN provider_turn_refs ref ON ref.turn_id = t.turn_id
    WHERE (j.state = 'queued' AND t.status IN ('queued', 'running'))
      OR (j.state = 'dispatched' AND j.lease_until <= clock_timestamp() AND t.status IN ('running', 'stopping'))
    ORDER BY j.created_at, j.turn_id LIMIT 1 FOR UPDATE OF c SKIP LOCKED
  `)
  return candidate
}

async function claimAvailable(tx: Transaction, workerId: string, leaseMs: number): Promise<Execution | null> {
  const candidate = await nextCandidate(tx)
  if (!candidate) return null
  const lease = await tx.run(`
    UPDATE execution_jobs SET state = CASE WHEN state = 'queued' THEN 'claimed' ELSE state END,
      lease_owner = $2, lease_version = lease_version + 1,
      lease_until = ${leaseDeadline(tx)}
    WHERE turn_id = $1 AND state = $4 AND (state = 'queued' OR lease_until <= clock_timestamp())
      AND lease_version = $5
  `, [candidate.turn_id, workerId, leaseMs, candidate.state, candidate.lease_version])
  if (!lease) return null
  const job = {
    pluginChangeToken: candidate.plugin_change_token, systemPluginChangeToken: candidate.system_plugin_change_token,
    skillChangeToken: candidate.skill_change_token, systemSkillChangeToken: candidate.system_skill_change_token,
    userId: candidate.owner_id, username: candidate.username, projectId: String(candidate.project_id),
    userDisplayName: candidate.user_name, projectName: candidate.project_name, projectKind: candidate.project_kind,
    librarySpaceId: candidate.library_space_id === null ? null : String(candidate.library_space_id),
    previousLibraryInputs: await previousInputs(tx, candidate.retry_of_turn_id),
    hasLibraryHistory: candidate.has_library_history,
    conversationId: String(candidate.conversation_id), turnId: candidate.turn_id, userMessageId: candidate.user_message_id,
    expertId: candidate.expert_id === null ? null : String(candidate.expert_id), hasExpertHistory: candidate.has_expert_history,
    ...(candidate.model_id === null ? {} : { modelId: candidate.model_id }),
    expertResources: candidate.expert_resources ?? undefined,
    text: candidate.body, fileRefs: (await messageFiles(tx, [candidate.user_message_id])).get(candidate.user_message_id) ?? [],
    threadId: candidate.provider_thread_id, workerId, leaseVersion: candidate.lease_version + 1,
    ...(candidate.state === 'dispatched' ? { recovery: { providerTurnId: candidate.provider_turn_id } } : {}),
  }
  if (candidate.status === 'queued') {
    const running = await writeByBusinessId<TurnRow>(tx, 'turns', `
      UPDATE turns SET status = 'running', started_at = clock_timestamp() WHERE turn_id = $1
    `, [job.turnId])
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
      const row = await activeJob(tx, job)
      if (!row || (row.status !== 'running' && row.status !== 'stopping')) return null
      await tx.rows(`
        UPDATE execution_jobs SET lease_until = ${leaseDeadline(tx)}
        WHERE turn_id = $1 AND lease_version = $2
      `, [job.turnId, job.leaseVersion, leaseMs])
      return row.status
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

  // Checks may finish after the reply. Serialize transitions on the conversation,
  // and discard results superseded by a new turn, a new lease or a new selection.
  pluginNotice(job: Execution, state: TurnPluginNotice['state']): Promise<void> {
    return this.database.transaction(async tx => {
      // Match project deletion's catalog-before-conversation lock order. This
      // also fences the first installation, when there is no token row yet.
      await tx.rows('SELECT id FROM schema_migrations FOR SHARE')
      const chat = await visibleConversation(tx, job, job.conversationId, 'write')
      if (chat.removed_project_id !== null || String(chat.project_id) !== job.projectId) return
      const [previous] = await tx.rows<{ payload: unknown }>(`
        SELECT payload FROM conversation_events WHERE conversation_id = CAST($1 AS BIGINT)
          AND type = 'turn.plugin_notice' ORDER BY seq DESC LIMIT 1
      `, [job.conversationId])
      const prior = previous ? turnPluginNoticeSchema.parse(previous.payload).state : 'recovered'
      if (prior === state) return

      const [current] = await tx.rows(`
        SELECT 1 FROM execution_jobs j WHERE j.conversation_id = CAST($1 AS BIGINT)
          AND j.turn_id = $2 AND j.lease_version = $3
          AND (j.state = 'closed' OR (j.state IN ('claimed', 'dispatched')
            AND j.lease_owner = $4 AND j.lease_until > clock_timestamp()))
          AND j.turn_id = (SELECT turn_id FROM conversation_events
            WHERE conversation_id = CAST($1 AS BIGINT) AND type = 'turn.queued' ORDER BY seq DESC LIMIT 1)
      `, [job.conversationId, job.turnId, job.leaseVersion, job.workerId])
      if (!current || job.systemPluginChangeToken !== await currentResourceToken(tx, systemResourceOwner, 'plugin')
        || job.pluginChangeToken !== await currentResourceToken(tx, job.userId, 'plugin')) return
      await appendEvent(tx, job, 'turn.plugin_notice', turnPluginNoticeSchema.parse({ state }))
    })
  }

  skillNotices(job: Execution, notices: readonly TurnSkillNotice[]): Promise<void> {
    return this.database.transaction(async tx => {
      await authorizeJob(tx, job, 'claimed')
      await appendEvent(tx, job, 'turn.skill_notice', turnSkillNoticesSchema.parse({ notices }))
    })
  }

  beginDispatch(job: Execution, libraryInputs: readonly LibraryInput[] = [], expertResources: readonly ExpertCapabilityRef[] = [],
    verifiedSkillToken?: string | null, verifiedSystemToken?: string | null): Promise<void> {
    return this.database.transaction(async (tx) => {
      const row = await authorizeJob(tx, job, 'claimed')
      if ((verifiedSystemToken !== undefined && !await skillTokenCurrent(tx, systemResourceOwner, verifiedSystemToken))
        || (verifiedSkillToken !== undefined && !await skillTokenCurrent(tx, job.userId, verifiedSkillToken))) {
        throw new StoreError('SKILL_SELECTION_CHANGED', 409)
      }
      const threads = await tx.rows(
        'SELECT 1 FROM provider_threads WHERE conversation_id = CAST($1 AS BIGINT)',
        [job.conversationId],
      )
      if (threads.length === 0) throw new StoreError('PROVIDER_THREAD_UNBOUND', 409)
      for (const [position, input] of libraryInputs.entries()) {
        const { version } = await authorizedVersion(tx, job, input.versionId,
          row.library_space_id === null ? null : String(row.library_space_id))
        if (!version.can_read) throw new StoreError('ATTACHMENT_NOT_READY', 422)
        await tx.rows(`
          INSERT INTO turn_library_inputs (conversation_id, turn_id, position, version_id, characters, digest)
          VALUES ($1, $2, $3, $4, $5, $6)
        `, [job.conversationId, job.turnId, position, version.id, input.characters, input.digest])
      }
      const expert = await resolveTurnExpert(tx, job, row)
      if (expert) {
        await tx.rows(`
          UPDATE turns SET expert_name = $2, expert_version = $3, expert_resources = $4::jsonb, expert_access_source = $5
          WHERE turn_id = $1
        `, [job.turnId, expert.name, expert.version, JSON.stringify(expertResources), expert.source ?? null])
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
      const previousMockThread = isMockProviderId(job.threadId, 'thread') && !isMockProviderId(threadId, 'thread') ? job.threadId : null
      // authorizeJob already holds the conversation lock. A provider ID may
      // also conflict with a different conversation; never upsert that row.
      const [previous] = await tx.rows<{ provider_thread_id: string }>(`
        SELECT provider_thread_id FROM provider_threads WHERE conversation_id = CAST($1 AS BIGINT)
      `, [job.conversationId])
      if (previous?.provider_thread_id === threadId) return
      if (previous) {
        if (previous.provider_thread_id !== previousMockThread) throw new StoreError('PROVIDER_THREAD_CONFLICT', 409)
        try {
          await tx.rows('UPDATE provider_threads SET provider_thread_id = $2 WHERE conversation_id = CAST($1 AS BIGINT)',
            [job.conversationId, threadId])
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === '23505') throw new StoreError('PROVIDER_THREAD_CONFLICT', 409)
          throw error
        }
        return
      }
      const written = await tx.run(`
        INSERT INTO provider_threads (conversation_id, provider_id, runtime_scope_id, provider_thread_id)
        VALUES ($1, 'codex', 'platform', $2) ON CONFLICT DO NOTHING
      `, [job.conversationId, threadId])
      if (!written) throw new StoreError('PROVIDER_THREAD_CONFLICT', 409)
    })
  }

  bindTurn(job: Execution, providerTurnId: string): Promise<void> {
    return this.database.transaction(async (tx) => {
      const row = await activeJob(tx, job)
      if (!row || row.state !== 'dispatched') throw new StoreError('LEASE_LOST', 409)
      const written = await tx.run(`
        INSERT INTO provider_turn_refs (conversation_id, turn_id, provider_turn_id)
        VALUES ($1, $2, $3) ON CONFLICT DO NOTHING
      `, [job.conversationId, job.turnId, providerTurnId])
      if (!written) {
        const [previous] = await tx.rows<{ provider_turn_id: string }>(
          'SELECT provider_turn_id FROM provider_turn_refs WHERE turn_id = $1', [job.turnId])
        if (previous?.provider_turn_id !== providerTurnId) throw new StoreError('PROVIDER_TURN_CONFLICT', 409)
      }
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
        SELECT ${rowColumns('turns', 't.')}, j.state FROM turns t JOIN execution_jobs j ON j.turn_id = t.turn_id
        WHERE t.conversation_id = CAST($1 AS BIGINT) AND t.turn_id = $2
      `, [id, turnId])
      if (!row) throw new StoreError('NOT_FOUND', 404)
      if (row.status !== 'queued' && row.status !== 'running') return turn(row)
      const ids = { conversationId: id, turnId }
      if (row.state !== 'dispatched') {
        await tx.rows('UPDATE turns SET stop_requested_at = clock_timestamp() WHERE turn_id = $1', [turnId])
        return terminal(tx, ids, 'stopped', null, 'known')
      }
      const stopping = await writeByBusinessId<TurnRow>(tx, 'turns', `
        UPDATE turns SET status = 'stopping', stop_requested_at = clock_timestamp()
        WHERE turn_id = $1
      `, [turnId])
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
      const [previous] = await tx.rows<MessageRow>(`SELECT ${rowColumns('messages')} FROM messages WHERE reply_to_turn_id = $1`, [job.turnId])
      if (mode === 'replace' && text === (previous?.body ?? '')) return
      let reply: MessageRow
      if (previous) {
        const body = mode === 'append' ? previous.body + text : text
        await tx.rows('UPDATE messages SET body = $2 WHERE message_id = $1', [previous.message_id, body])
        reply = { ...previous, body }
      } else {
        reply = await writeByBusinessId<MessageRow>(tx, 'messages', `
          INSERT INTO messages (message_id, conversation_id, message_seq, role, body, reply_to_turn_id)
          VALUES ($1, $2, $3, 'assistant', $4, $5)
        `, [
          randomUUID(), job.conversationId,
          await nextMessageSequence(tx, job.conversationId), text, job.turnId,
        ])
      }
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
