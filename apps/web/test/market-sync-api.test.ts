import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SyncSummary } from '../src/features/plugins/MarketSyncRecord'
import { afterEach, expect, test, vi } from 'vitest'
import { syncApi } from '../src/features/plugins/market-sync-api'

afterEach(() => vi.unstubAllGlobals())

test('sync task filters are scoped to the source with no blank parameters', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ success: true, data: { items: [], total: 0 } }))
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal
  await syncApi.tasks('samples', { page: 2, limit: 10, operator: 'ops.beta', status: 'failed', from: '', to: '' }, signal)
  const url = new URL(String(fetch.mock.calls[0]?.[0]), 'http://example.invalid')
  expect(url.pathname).toBe('/api/v1/admin/market/sources/samples/sync-tasks')
  expect(Object.fromEntries(url.searchParams)).toEqual({ page: '2', limit: '10', operator: 'ops.beta', status: 'failed' })
  expect(fetch.mock.calls[0]?.[1]?.signal).toBe(signal)
})

test('exclusion writes keep names in a URL parameter and omit blank reasons', async () => {
  const skillCode = '研发/记录'
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () =>
    Response.json({ success: true, data: { skillCode } }))
  vi.stubGlobal('fetch', fetch)
  await syncApi.exclude('team', skillCode, '')
  await syncApi.restore('team', skillCode)
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({ skillCode })
  expect(fetch).toHaveBeenLastCalledWith('/api/v1/admin/market/sources/team/exclusions?skillCode=' + encodeURIComponent(skillCode),
    expect.objectContaining({ method: 'DELETE' }))
})

test('dot-segment skill codes cannot turn exclusion removal into a source deletion', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ success: true, data: { skillCode: '..' } }))
  vi.stubGlobal('fetch', fetch)
  await syncApi.restore('team', '..')
  const url = new URL(String(fetch.mock.calls[0]?.[0]), 'http://example.invalid')
  expect(url.pathname).toBe('/api/v1/admin/market/sources/team/exclusions')
  expect(url.searchParams.get('skillCode')).toBe('..')
})

const task = { id: '2', sourceCode: 'samples', sourceName: '例子', repoUrl: 'https://github.com/example/repo',
  repoRef: 'main', skillsRoot: '', internalBranch: 'external/samples', triggerType: 'manual', parentTaskId: null,
  operatorUsername: 'admin', upstreamCommit: null, beforeCommit: null, afterCommit: null, status: 'pending',
  phase: 'preparing', totalCount: 0, createdCount: 0, updatedCount: 0, unchangedCount: 0, unlistedCount: 0,
  relistedCount: 0, skippedCount: 0, failedCount: 0, createdAt: '2026-12-12T10:00:00Z',
  startedAt: null, finishedAt: null, errorMessage: null } as const

test('past credential failures retain the original reason and offer an anonymous retry', () => {
  const errorMessage = '同步未完成（MARKET_GIT_CREDENTIAL_REQUIRED）。请检查来源和仓库配置。'
  const html = renderToStaticMarkup(createElement(SyncSummary, {
    task: { ...task, status: 'failed', phase: 'finished', errorMessage }, noun: '技能',
  }))
  expect(html).toContain(errorMessage)
  expect(html).toContain('公开仓库无需凭据，可直接重试')
})

test('manual sync and retry have distinct routes and read the returned task record', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ success: true, data: task }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { ...task, id: '3', triggerType: 'retry', parentTaskId: '2' } }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { task, details: [] } }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { items: [{ skillCode: 'qa', reason: '停用' }] } }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { skillCode: 'qa' } }))
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal
  const root = '/api/v1/admin/market/sources/samples/sync-tasks'
  await expect(syncApi.start('samples')).resolves.toMatchObject({ triggerType: 'manual' })
  expect(fetch).toHaveBeenLastCalledWith(root, expect.objectContaining({ method: 'POST' }))
  await expect(syncApi.start('samples', '2')).resolves.toMatchObject({ triggerType: 'retry', parentTaskId: '2' })
  expect(fetch).toHaveBeenLastCalledWith(root + '/2/retry', expect.objectContaining({ method: 'POST' }))
  await expect(syncApi.record('samples', '2', signal)).resolves.toMatchObject({ task: { id: '2' } })
  expect(fetch).toHaveBeenLastCalledWith(root + '/2', expect.objectContaining({ signal }))
  await expect(syncApi.exclusions('samples', signal)).resolves.toEqual({ items: [{ skillCode: 'qa', reason: '停用' }] })
  await syncApi.exclude('samples', 'qa', '停用')
  expect(fetch.mock.calls[4]?.[1]?.body).toEqual(JSON.stringify({ skillCode: 'qa', reason: '停用' }))
})

test('admin previews bind the source, card and version and respect cancellation', async () => {
  const data = { commit: 'a'.repeat(40), directories: [], files: [{ path: 'SKILL.md', content: 'YWJj' }] }
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ success: true, data }))
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal
  await expect(syncApi.preview('openai-skills', '71', 4, signal)).resolves.toEqual(data)
  expect(fetch).toHaveBeenCalledWith('/api/v1/admin/market/sources/openai-skills/items/71/sources?version=4',
    expect.objectContaining({ signal, cache: 'no-store' }))
})
