import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { PublicationOperation } from '@agent-server/protocol'
import { expect, test } from 'vitest'
import { PublicationStatus, publicationActive } from '../src/features/plugins/PublicationOperation'

const operation: PublicationOperation = {
  requestId: '22080547-6168-4c4e-8625-b32258889e86', categoryId: 'office', version: 2,
  status: 'pending', attemptCount: 0, lastError: null, nextAttemptAt: null,
}
function display(changes: Partial<PublicationOperation>, publishedVersion?: number) {
  return renderToStaticMarkup(createElement(PublicationStatus, {
    operation: { ...operation, ...changes }, publishedVersion, retry() {}, cancel() {}, reload() {},
  }))
}

test('shows first publication, updates and delayed retries without claiming the new version is live', () => {
  for (const status of ['running', 'pending', 'git_completed'] as const) {
    expect(publicationActive({ ...operation, status })).toBe(true)
    expect(display({ status })).toContain('发布中')
    const update = display({ status }, 1)
    expect(update).toContain('更新发布中')
    expect(update).toContain('取消发布')
    expect(update).not.toContain('已发布')
  }
  const wait = display({ attemptCount: 2, nextAttemptAt: '2026-12-17T03:00:00.000Z', lastError: 'SKILL_GIT_UNAVAILABLE' }, 1)
  expect(wait).toContain('等待重试')
  expect(wait).toContain('已尝试 2 次')
  expect(wait).toContain('发布仓库暂时不可用')
  expect(wait).toContain('2026-12-17T03:00:00.000Z')
  expect(wait).not.toContain('SKILL_GIT_UNAVAILABLE')
})

test('only a matching live listing is marked published, failed operations can be retried', () => {
  expect(display({ status: 'completed' }, 2)).toContain('已发布')
  expect(display({ status: 'completed' })).toBe('')
  expect(display({ status: 'completed' }, 1)).toBe('')
  const failure = display({ status: 'failed', lastError: 'INTERNAL_PRIVATE_CODE' }, 1)
  expect(failure).toContain('发布失败')
  expect(failure).toContain('重试发布')
  expect(failure).not.toContain('INTERNAL_PRIVATE_CODE')
  for (const status of ['failed', 'cancelled', 'superseded', 'completed'] as const) {
    expect(publicationActive({ ...operation, status })).toBe(false)
    expect(display({ status })).not.toContain('>取消发布</button>')
  }
})
