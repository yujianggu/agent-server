import { expect, test } from 'vitest'
import { publicationOperationSchema } from '../src/index.js'

const summary = {
  requestId: '22080547-6168-4c4e-8625-b32258889e86', categoryId: 'office', version: 3,
  status: 'pending', attemptCount: 0, nextAttemptAt: '2026-12-17T02:10:00.000Z', lastError: null,
}

test('publication operations expose only public status and retry information', () => {
  for (const status of ['pending', 'running', 'git_completed', 'completed', 'failed', 'superseded', 'cancelled']) {
    const value = { ...summary, status }
    expect(publicationOperationSchema.parse({ ...value, lease: 'hidden', remote: 'private' })).toEqual(value)
  }
  expect(publicationOperationSchema.parse({ ...summary, nextAttemptAt: null, lastError: 'SKILL_GIT_UNAVAILABLE' }))
    .toMatchObject({ nextAttemptAt: null, lastError: 'SKILL_GIT_UNAVAILABLE' })
  for (const patch of [{ requestId: 'id' }, { status: 'unknown' }, { version: 0 }, { categoryId: '../office' },
    { attemptCount: -1 }, { attemptCount: 0.5 }, { nextAttemptAt: 'not a date' }, { lastError: 'unexpected /path' }]) {
    expect(publicationOperationSchema.safeParse({ ...summary, ...patch }).success).toBe(false)
  }
})
