import { Temporal } from '@js-temporal/polyfill'
import { idSchema, taskIdSchema, type ScheduledTask, type TaskDetail, type TaskInput, type TaskPatch, type TaskRun } from '@agent-server/protocol'
import type { TaskRepository } from '../../modules/tasks/ports/task-repository.js'
import type { Database, Transaction } from './database.js'
import { createConversation } from './create-conversation.js'
import { insertWithIdentity } from './generated-identity.js'
import { claimRequest, recordRequest, requestKey } from './idempotency.js'
import { activeTurnPredicate, checkAccess, requiredRow, rowColumns, writeByBusinessId, StoreError, type Actor } from './model.js'
import { ensurePersonalProject } from './personal-project.js'
import { submitInTransaction } from './submissions.js'

type TaskRow = {
  id: string | number
  workspace_id: string
  owner_id: string
  conversation_id: string | number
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
    id: String(row.id), conversationId: String(row.conversation_id), name: row.name, prompt: row.prompt,
    frequency: row.frequency, timeZone: row.time_zone, startAt: row.start_at.toISOString(),
    status: row.status, nextRunAt: row.next_run_at?.toISOString() ?? null,
  }
}

async function resolveTaskReference(tx: Transaction, workspaceId: string, reference: string) {
  if (taskIdSchema.safeParse(reference).success) return reference
  if (!idSchema.safeParse(reference).success) throw new StoreError('NOT_FOUND', 404)
  const [alias] = await tx.rows<{ task_id: string | number }>(`
    SELECT task_id FROM scheduled_task_legacy_ids
    WHERE workspace_id = $1 AND legacy_task_id = $2
  `, [workspaceId, reference.toLowerCase()])
  if (!alias) throw new StoreError('NOT_FOUND', 404)
  return String(alias.task_id)
}

function toRun(row: RunRow): TaskRun {
  return { turnId: row.turn_id, trigger: row.trigger, startedAt: row.started_at.toISOString(), status: row.status }
}

async function ownedTask(tx: Transaction, actor: Actor, id: string, lock = false): Promise<TaskRow> {
  await checkAccess(tx, actor, null)
  const taskId = await resolveTaskReference(tx, actor.workspaceId, id)
  const [row] = await tx.rows<TaskRow>(`
    SELECT ${rowColumns('scheduled_tasks')} FROM scheduled_tasks
    WHERE workspace_id = $1 AND owner_id = $2 AND id = CAST($3 AS BIGINT)
    ${lock ? 'FOR UPDATE' : ''}
  `, [actor.workspaceId, actor.userId, taskId])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  return row
}

function nextOccurrence(input: TaskInput, now: Date): Date {
  const start = new Date(input.startAt)
  if (start > now || input.frequency === 'once') return start
  const intervalDays = input.frequency === 'daily' ? 1 : 7
  const zone = input.timeZone
  const localTime = (date: Date) =>
    Temporal.Instant.fromEpochMilliseconds(date.getTime()).toZonedDateTimeISO(zone).toPlainDateTime()
  const anchor = localTime(start)
  const days = anchor.toPlainDate().until(localTime(now).toPlainDate()).days
  const span = Math.max(0, Math.floor(days / intervalDays)) * intervalDays

  // Preserve the exact first instant. For later occurrences, shift gaps
  // forward and choose the later instant when the clock repeats an hour.
  const instant = (offset: number) => offset === 0 ? start : new Date(
    anchor.add({ days: offset }).toZonedDateTime(zone, { disambiguation: 'later' }).epochMilliseconds,
  )
  const candidate = instant(span)
  return candidate > now ? candidate : instant(span + intervalDays)
}

function scheduleInput(input: TaskInput): Date {
  try {
    new Intl.DateTimeFormat('en', { timeZone: input.timeZone })
  } catch {
    throw new StoreError('INVALID_INPUT', 400)
  }
  const now = new Date()
  const next = nextOccurrence(input, now)
  if (next <= now) throw new StoreError('TASK_START_IN_PAST', 400)
  return next
}

async function enqueueRun(tx: Transaction, task: TaskRow, trigger: TaskRun['trigger'], now: Date): Promise<TaskRun> {
  const actor = { workspaceId: task.workspace_id, userId: task.owner_id }
  const { turnId } = await submitInTransaction(tx, actor, undefined, { text: task.prompt }, String(task.conversation_id))
  await tx.rows(`
    INSERT INTO scheduled_task_runs (task_id, workspace_id, conversation_id, turn_id, "trigger", started_at)
    VALUES ($1, $2, $3, $4, $5, $6)
  `, [task.id, task.workspace_id, task.conversation_id, turnId, trigger, now])
  return { turnId, trigger, startedAt: now.toISOString(), status: 'queued' }
}

async function changeStatus(
  tx: Transaction, previous: TaskRow, status: 'enabled' | 'paused',
): Promise<ScheduledTask> {
  if (previous.status === status || (previous.status === 'completed' && status === 'paused')) return toTask(previous)
  const task = toTask(previous)
  const next = status === 'paused' ? null
    : previous.status === 'completed' ? scheduleInput(task) : nextOccurrence(task, new Date())
  return toTask(await writeByBusinessId<TaskRow>(tx, 'scheduled_tasks', `
    UPDATE scheduled_tasks SET status = $2, next_run_at = $3 WHERE id = CAST($1 AS BIGINT)
  `, [task.id, status, next]))
}

export class TaskQueries implements TaskRepository {
  constructor(private readonly database: Database, private readonly executionUserId?: string) {}

  list(actor: Actor): Promise<ScheduledTask[]> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      const rows = await tx.rows<TaskRow>(`
        SELECT ${rowColumns('scheduled_tasks')} FROM scheduled_tasks
        WHERE workspace_id = $1 AND owner_id = $2 ORDER BY created_at DESC, id DESC
      `, [actor.workspaceId, actor.userId])
      return rows.map(toTask)
    })
  }

  detail(actor: Actor, id: string): Promise<TaskDetail> {
    return this.database.transaction(async (tx) => {
      const task = await ownedTask(tx, actor, id)
      const runs = await tx.rows<RunRow>(`
        SELECT latest.turn_id, r."trigger", r.started_at, latest.status
        FROM scheduled_task_runs r JOIN turns original
          ON (original.workspace_id, original.conversation_id, original.turn_id) = (r.workspace_id, r.conversation_id, r.turn_id)
        JOIN turns latest ON latest.turn_id = (
          SELECT retry.turn_id FROM turns retry
          WHERE retry.conversation_id = original.conversation_id AND retry.user_message_id = original.user_message_id
          ORDER BY retry.attempt DESC LIMIT 1
        )
        WHERE r.task_id = CAST($1 AS BIGINT) ORDER BY r.started_at DESC, r.turn_id DESC LIMIT 20
      `, [task.id])
      return { task: toTask(task), runs: runs.map(toRun) }
    })
  }

  create(actor: Actor, key: string, input: TaskInput): Promise<ScheduledTask> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      const identity = requestKey(actor, actor.workspaceId, 'create-task', key)
      const replay = await claimRequest<ScheduledTask>(tx, identity, input)
      if (replay) return replay
      const next = scheduleInput(input)
      const projectId = await ensurePersonalProject(tx, actor)
      const conversationId = await createConversation(tx, actor, projectId, input.name)
      const id = await insertWithIdentity(tx, `
        INSERT INTO scheduled_tasks (workspace_id, owner_id, conversation_id, name, prompt, frequency,
          start_at, time_zone, status, next_run_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'enabled', $9)
      `, [actor.workspaceId, actor.userId, conversationId, input.name, input.prompt,
        input.frequency, new Date(input.startAt), input.timeZone, next])
      if (!id) throw new Error('Expected new task ID')
      const rows = await tx.rows<TaskRow>(`SELECT ${rowColumns('scheduled_tasks')} FROM scheduled_tasks
        WHERE id = CAST($1 AS BIGINT)`, [id])
      const created = toTask(requiredRow(rows))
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
      const next = scheduleChanged ? scheduleInput(input) : previous.next_run_at
      const status = scheduleChanged && previous.status === 'completed' ? 'enabled' : previous.status
      const updated = await writeByBusinessId<TaskRow>(tx, 'scheduled_tasks', `
        UPDATE scheduled_tasks SET name = $2, prompt = $3, frequency = $4, start_at = $5,
          time_zone = $6, status = $7, next_run_at = $8 WHERE id = CAST($1 AS BIGINT)
      `, [String(previous.id), input.name, input.prompt, input.frequency, new Date(input.startAt), input.timeZone, status,
        status === 'enabled' ? next : null])
      if (input.name !== previous.name) {
        await tx.rows(`
          UPDATE conversations SET title = $4 WHERE workspace_id = $1 AND owner_id = $2 AND id = CAST($3 AS BIGINT)
        `, [actor.workspaceId, actor.userId, previous.conversation_id, input.name])
      }
      return toTask(updated)
    })
  }

  run(actor: Actor, id: string, key: string): Promise<TaskRun> {
    return this.database.transaction(async (tx) => {
      const task = await ownedTask(tx, actor, id, true)
      const identity = requestKey(actor, String(task.id), 'run-task', key)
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
          SELECT ${rowColumns('scheduled_tasks', 't.')} FROM scheduled_tasks t
          JOIN workspace_memberships w ON (w.workspace_id, w.user_id) = (t.workspace_id, t.owner_id) AND w.active
          JOIN users u ON u.user_id = t.owner_id AND u.active
          WHERE t.status = 'enabled' AND t.next_run_at <= $1 AND ($2::text IS NULL OR t.owner_id = $2) AND NOT EXISTS (
            SELECT 1 FROM turns WHERE conversation_id = t.conversation_id AND ${activeTurnPredicate}
          )
          ORDER BY t.next_run_at, t.id LIMIT 1 FOR UPDATE OF t SKIP LOCKED
        `, [now, this.executionUserId ?? null])
        if (!task) return false

        await enqueueRun(tx, task, 'scheduled', now)
        const completed = task.frequency === 'once'
        const next = completed ? null : nextOccurrence(toTask(task), now)
        await tx.rows('UPDATE scheduled_tasks SET status = $2, next_run_at = $3 WHERE id = CAST($1 AS BIGINT)', [
          task.id, completed ? 'completed' : 'enabled', next,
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
