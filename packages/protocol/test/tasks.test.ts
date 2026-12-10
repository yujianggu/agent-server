import { expect, test } from 'vitest'
import { scheduledTaskSchema, taskInputSchema, taskPatchSchema } from '../src/tasks.js'

const input = {
  name: '  工程简报  ', prompt: '  整理工程进展  ', frequency: 'weekly',
  startAt: '2040-06-01T10:30:00+08:00', timeZone: 'Asia/Shanghai',
}

test('normalizes task input and rejects unsupported schedules', () => {
  expect(taskInputSchema.parse(input)).toEqual({
    ...input, name: '工程简报', prompt: '整理工程进展', startAt: '2040-06-01T02:30:00.000Z',
  })
  for (const invalid of [
    { name: '\u0000' }, { prompt: '  ' }, { startAt: '1900-01-01T00:00:00Z' },
    { startAt: '2040-06-01T10:30:00' }, { timeZone: '+08:00' }, { timeZone: 'Mars/Olympus' }, { frequency: 'monthly' },
  ]) expect(taskInputSchema.safeParse({ ...input, ...invalid }).success).toBe(false)
  expect(taskPatchSchema.safeParse({ ...input, status: 'enabled' }).success).toBe(false)
  expect(taskPatchSchema.parse({ status: 'paused' })).toEqual({ status: 'paused' })
})

test('returns a task and its chat as exact decimal identities', () => {
  const task = {
    ...taskInputSchema.parse(input), conversationId: '9007199254740997', id: '9223372036854775807',
    status: 'enabled', nextRunAt: '2040-06-01T02:30:00.000Z',
  }
  expect(scheduledTaskSchema.parse(task)).toEqual(task)
  expect(scheduledTaskSchema.safeParse({ ...task, id: '9223372036854775808' }).success).toBe(false)
  expect(scheduledTaskSchema.safeParse({ ...task, id: 'b95467de-518c-4acc-98bf-e95739f1c4e1' }).success).toBe(false)
})
