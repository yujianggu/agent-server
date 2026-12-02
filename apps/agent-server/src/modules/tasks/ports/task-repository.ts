import type { ScheduledTask, TaskDetail, TaskInput, TaskPatch, TaskRun } from '@agent-server/protocol'
import type { Actor } from '../../conversations/ports/conversation-repository.js'

export interface TaskRepository {
  list(actor: Actor): Promise<ScheduledTask[]>
  detail(actor: Actor, id: string): Promise<TaskDetail>
  create(actor: Actor, key: string, input: TaskInput): Promise<ScheduledTask>
  update(actor: Actor, id: string, input: TaskPatch): Promise<ScheduledTask>
  run(actor: Actor, id: string, key: string): Promise<TaskRun>
  dispatchNext(now?: Date): Promise<boolean>
}
