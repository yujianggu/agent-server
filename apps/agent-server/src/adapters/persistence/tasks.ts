import { randomUUID } from 'node:crypto'
import type { ScheduledTask, TaskDetail, TaskInput, TaskPatch, TaskRun } from '@agent-server/protocol'
import type { TaskRepository } from '../../modules/tasks/ports/task-repository.js'
import type { Database, Transaction } from './database.js'
import { claimRequest, recordRequest, requestKey } from './idempotency.js'
import { activeTurnPredicate, checkAccess, requiredRow, StoreError, type Actor } from './model.js'
import { submitInTransaction } from './submissions.js'

type TaskRow = {
  id: string
  workspace_id: string
  owner_id: string
  conversation_id: string
  name: string
  prompt: string
  frequency: TaskInput['frequency']
  time_zone: string
  start_at: Date
  status: ScheduledTask['status']
  next_run_at: Date | null
}

type RunRow = {
  turn_id: string
  trigger: TaskRun['trigger']
  started_at: Date
  status: TaskRun['status']
}

function toTask(row: TaskRow): ScheduledTask {
  return {
    id: row.id, conversationId: row.conversation_id, name: row.name, prompt: row.prompt,
    frequency: row.frequency, timeZone: row.time_zone, startAt: row.start_at.toISOString(),
    status: row.status, nextRunAt: row.next_run_at?.toISOString() ?? null,
  }
}

function toRun(row: RunRow): TaskRun {
  return { turnId: row.turn_id, trigger: row.trigger, startedAt: row.started_at.toISOString(), status: row.status }
}

async function ownedTask(tx: Transaction, actor: Actor, id: string, lock = false): Promise<TaskRow> {
  await checkAccess(tx, actor, null)
  const [row] = await tx.rows<TaskRow>(`
    SELECT * FROM scheduled_tasks WHERE workspace_id = $1 AND owner_id = $2 AND id = $3
    ${lock ? 'FOR UPDATE' : ''}
  `, [actor.workspaceId, actor.userId, id])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  return row
}

async function checkTimeZone(tx: Transaction, timeZone: string) {
  const zones = await tx.rows('SELECT 1 FROM pg_timezone_names WHERE lower(name) = lower($1)', [timeZone])
  if (!zones.length) throw new StoreError('INVALID_INPUT', 400)
}

async function nextOccurrence(tx: Transaction, input: TaskInput, now: Date): Promise<Date> {
  const start = new Date(input.startAt)
  if (start > now || input.frequency === 'once') return start
  const intervalDays = input.frequency === 'daily' ? 1 : 7
  // Compute from the original local clock time so a DST transition cannot move future slots.
  return requiredRow(await tx.rows<{ next_run_at: Date }>(`
    WITH local_times AS (
      SELECT $1::timestamptz AT TIME ZONE $2 AS anchor, $3::timestamptz AT TIME ZONE $2 AS local_now
    ), occurrence AS (
      SELECT anchor, ((local_now::date - anchor::date) / $4::integer * $4) * INTERVAL '1 day' AS span
      FROM local_times
    ), resolved AS (
      SELECT anchor + span AS candidate,
        CASE WHEN span = INTERVAL '0' THEN $1::timestamptz ELSE (anchor + span) AT TIME ZONE $2 END AS instant
      FROM occurrence
    )
    SELECT CASE WHEN instant > $3::timestamptz THEN instant
      ELSE (candidate + $4::integer * INTERVAL '1 day') AT TIME ZONE $2 END AS next_run_at
    FROM resolved
  `, [input.startAt, input.timeZone, now.toISOString(), intervalDays])).next_run_at
}

async function scheduleInput(tx: Transaction, input: TaskInput): Promise<Date> {
  await checkTimeZone(tx, input.timeZone)
  const now = new Date()
  const next = await nextOccurrence(tx, input, now)
  if (next <= now) throw new StoreError('TASK_START_IN_PAST', 400)
  return next
}

async function enqueueRun(tx: Transaction, task: TaskRow, trigger: TaskRun['trigger'], now: Date): Promise<TaskRun> {
  const actor = { workspaceId: task.workspace_id, userId: task.owner_id }
  const { turnId } = await submitInTransaction(tx, actor, undefined, { text: task.prompt }, task.conversation_id)
  await tx.rows(`
    INSERT INTO scheduled_task_runs (task_id, workspace_id, conversation_id, turn_id, trigger, started_at)
    VALUES ($1, $2, $3, $4, $5, $6)
  `, [task.id, task.workspace_id, task.conversation_id, turnId, trigger, now.toISOString()])
  return { turnId, trigger, startedAt: now.toISOString(), status: 'queued' }
}

async function changeStatus(
  tx: Transaction, previous: TaskRow, status: 'enabled' | 'paused',
): Promise<ScheduledTask> {
  if (previous.status === status || (previous.status === 'completed' && status === 'paused')) return toTask(previous)
  const task = toTask(previous)
  const next = status === 'paused' ? null
    : previous.status === 'completed' ? await scheduleInput(tx, task) : await nextOccurrence(tx, task, new Date())
  return toTask(requiredRow(await tx.rows<TaskRow>(`
    UPDATE scheduled_tasks SET status = $2, next_run_at = $3 WHERE id = $1 RETURNING *
  `, [task.id, status, next?.toISOString() ?? null])))
}

export class TaskQueries implements TaskRepository {
  constructor(private readonly database: Database) {}

  list(actor: Actor): Promise<ScheduledTask[]> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      const rows = await tx.rows<TaskRow>(`
        SELECT * FROM scheduled_tasks WHERE workspace_id = $1 AND owner_id = $2 ORDER BY created_at DESC, id DESC
      `, [actor.workspaceId, actor.userId])
      return rows.map(toTask)
    })
  }

  detail(actor: Actor, id: string): Promise<TaskDetail> {
    return this.database.transaction(async (tx) => {
      const task = await ownedTask(tx, actor, id)
      const runs = await tx.rows<RunRow>(`
        SELECT latest.id AS turn_id, r.trigger, r.started_at, latest.status
        FROM scheduled_task_runs r JOIN turns original
          ON (original.workspace_id, original.conversation_id, original.id) = (r.workspace_id, r.conversation_id, r.turn_id)
        CROSS JOIN LATERAL (
          SELECT id, status FROM turns
          WHERE conversation_id = original.conversation_id AND user_message_id = original.user_message_id
          ORDER BY attempt DESC LIMIT 1
        ) latest
        WHERE r.task_id = $1 ORDER BY r.started_at DESC, r.turn_id DESC LIMIT 20
      `, [id])
      return { task: toTask(task), runs: runs.map(toRun) }
    })
  }

  create(actor: Actor, key: string, input: TaskInput): Promise<ScheduledTask> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      const identity = requestKey(actor, actor.workspaceId, 'create-task', key)
      const replay = await claimRequest<ScheduledTask>(tx, identity, input)
      if (replay) return replay
      const next = await scheduleInput(tx, input)
      const conversationId = randomUUID()
      await tx.rows(`
        INSERT INTO conversations (id, workspace_id, owner_id, title, provider_id) VALUES ($1, $2, $3, $4, 'codex')
      `, [conversationId, actor.workspaceId, actor.userId, input.name])
      const created = toTask(requiredRow(await tx.rows<TaskRow>(`
        INSERT INTO scheduled_tasks (id, workspace_id, owner_id, conversation_id, name, prompt, frequency,
          start_at, time_zone, status, next_run_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'enabled', $10) RETURNING *
      `, [randomUUID(), actor.workspaceId, actor.userId, conversationId, input.name, input.prompt,
        input.frequency, input.startAt, input.timeZone, next.toISOString()])))
      await recordRequest(tx, identity, created)
      return created
    })
  }

  update(actor: Actor, id: string, input: TaskPatch): Promise<ScheduledTask> {
    return this.database.transaction(async (tx) => {
      const previous = await ownedTask(tx, actor, id, true)
      if ('status' in input) return changeStatus(tx, previous, input.status)

      const scheduleChanged = previous.frequency !== input.frequency || previous.time_zone !== input.timeZone
        || previous.start_at.getTime() !== new Date(input.startAt).getTime()
      const next = scheduleChanged ? await scheduleInput(tx, input) : previous.next_run_at
      const status = scheduleChanged && previous.status === 'completed' ? 'enabled' : previous.status
      const updated = requiredRow(await tx.rows<TaskRow>(`
        UPDATE scheduled_tasks SET name = $2, prompt = $3, frequency = $4, start_at = $5,
          time_zone = $6, status = $7, next_run_at = $8 WHERE id = $1 RETURNING *
      `, [id, input.name, input.prompt, input.frequency, input.startAt, input.timeZone, status,
        status === 'enabled' ? next?.toISOString() : null]))
      if (input.name !== previous.name) {
        await tx.rows(`
          UPDATE conversations SET title = $4 WHERE workspace_id = $1 AND owner_id = $2 AND id = $3
        `, [actor.workspaceId, actor.userId, previous.conversation_id, input.name])
      }
      return toTask(updated)
    })
  }

  run(actor: Actor, id: string, key: string): Promise<TaskRun> {
    return this.database.transaction(async (tx) => {
      const task = await ownedTask(tx, actor, id, true)
      const identity = requestKey(actor, id, 'run-task', key)
      const replay = await claimRequest<TaskRun>(tx, identity, {})
      if (replay) return replay
      const run = await enqueueRun(tx, task, 'manual', new Date())
      await recordRequest(tx, identity, run)
      return run
    })
  }

  async dispatchNext(now = new Date()): Promise<boolean> {
    try {
      return await this.database.transaction(async (tx) => {
        const [task] = await tx.rows<TaskRow>(`
          SELECT t.* FROM scheduled_tasks t
          JOIN workspace_memberships w ON (w.workspace_id, w.user_id) = (t.workspace_id, t.owner_id) AND w.active
          JOIN users u ON u.id = t.owner_id AND u.active
          WHERE t.status = 'enabled' AND t.next_run_at <= $1 AND NOT EXISTS (
            SELECT 1 FROM turns WHERE conversation_id = t.conversation_id AND ${activeTurnPredicate}
          )
          ORDER BY t.next_run_at, t.id LIMIT 1 FOR UPDATE OF t SKIP LOCKED
        `, [now.toISOString()])
        if (!task) return false

        await enqueueRun(tx, task, 'scheduled', now)
        const completed = task.frequency === 'once'
        const next = completed ? null : await nextOccurrence(tx, toTask(task), now)
        await tx.rows('UPDATE scheduled_tasks SET status = $2, next_run_at = $3 WHERE id = $1', [
          task.id, completed ? 'completed' : 'enabled', next?.toISOString() ?? null,
        ])
        return true
      })
    } catch (error) {
      // An ordinary chat turn or membership change can race the eligibility check.
      if (error instanceof StoreError && ['TURN_ACTIVE', 'FORBIDDEN', 'NOT_FOUND'].includes(error.code)) return false
      throw error
    }
  }
}
