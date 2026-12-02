import { expect, test } from 'vitest'
import { taskInputSchema, taskPatchSchema } from '../src/tasks.js'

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
