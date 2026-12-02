import {
  scheduledTaskSchema, taskDetailSchema, taskRunSchema, tasksSchema, type TaskInput, type TaskPatch,
} from '@agent-server/protocol'
import { request, write } from '../../api/client'

const taskPath = (id: string) => '/tasks/' + encodeURIComponent(id)

export const taskApi = {
  list: (signal: AbortSignal) => request('/tasks', tasksSchema, { signal }),
  detail: (id: string, signal: AbortSignal) => request(taskPath(id), taskDetailSchema, { signal }),
  create: (input: TaskInput, key: string) => request('/tasks', scheduledTaskSchema, write(input, 'POST', key)),
  update: (id: string, input: TaskPatch) => request(taskPath(id), scheduledTaskSchema, write(input, 'PATCH')),
  run: (id: string, key: string) => request(taskPath(id) + '/run', taskRunSchema, {
    method: 'POST', headers: { 'Idempotency-Key': key },
  }),
}
