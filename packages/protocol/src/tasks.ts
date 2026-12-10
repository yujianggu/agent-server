import { z } from 'zod'
import { conversationIdSchema, idSchema, taskIdSchema, taskReferenceSchema, timestamp, turnStatusSchema } from './primitives.js'

export { taskIdSchema, taskReferenceSchema } from './primitives.js'

const text = (max: number) => z.string().trim().min(1).max(max).refine((value) => !value.includes('\u0000'))
const timeZone = z.string().min(1).max(100).refine((value) => {
  if (!/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(value)) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch {
    return false
  }
})

export const taskInputSchema = z.strictObject({
  name: text(100),
  prompt: text(4000),
  frequency: z.enum(['once', 'daily', 'weekly']),
  startAt: timestamp
    .refine((value) => {
      const year = new Date(value).getUTCFullYear()
      return year >= 1970 && year <= 9999
    })
    .transform((value) => new Date(value).toISOString()),
  timeZone,
})
export const taskPatchSchema = z.union([
  taskInputSchema,
  z.strictObject({ status: z.enum(['enabled', 'paused']) }),
])
export const scheduledTaskSchema = taskInputSchema.extend({
  id: taskIdSchema,
  conversationId: conversationIdSchema,
  status: z.enum(['enabled', 'paused', 'completed']),
  nextRunAt: timestamp.nullable(),
})
export const taskRunSchema = z.object({
  turnId: idSchema,
  trigger: z.enum(['scheduled', 'manual']),
  startedAt: timestamp,
  status: turnStatusSchema,
})
export const tasksSchema = z.array(scheduledTaskSchema)
export const taskDetailSchema = z.object({ task: scheduledTaskSchema, runs: z.array(taskRunSchema) })

export function taskPagePath(pathname: string) {
  const match = /^\/tasks(?:\/([^/]+))?\/?$/.exec(pathname)
  if (!match || (match[1] && !taskReferenceSchema.safeParse(match[1]).success)) return
  return { taskId: match[1] }
}

export type TaskInput = z.infer<typeof taskInputSchema>
export type TaskPatch = z.infer<typeof taskPatchSchema>
export type ScheduledTask = z.infer<typeof scheduledTaskSchema>
export type TaskRun = z.infer<typeof taskRunSchema>
export type TaskDetail = z.infer<typeof taskDetailSchema>
