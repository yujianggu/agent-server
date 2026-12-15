import { afterEach, expect, test, vi } from 'vitest'
import { marketApi } from '../src/features/plugins/market-api'

const success = (data: object) => new Response(JSON.stringify({ success: true, data }))

afterEach(() => vi.unstubAllGlobals())

test('repository uninstall still reads a bare item identifier', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValue(success({ id: '712' })))
  await expect(marketApi.uninstall('712')).resolves.toEqual({ id: '712' })
})

test('source requests include the current market kind', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(success({ sources: [], canManage: false }))
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal

  await marketApi.sources('skill', signal)

  expect(fetch).toHaveBeenCalledWith('/api/v1/market/sources?kind=skill', expect.objectContaining({ signal }))
})

test('market pages submit each filter and pagination cursor without changing their values', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(success({ items: [], nextCursor: null, categories: [] }))
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal

  await marketApi.skillItems({ sourceCode: 'supply-quality', category: '数据 & 文档', q: 'R + D', cursor: 'A+/_=' }, signal)

  const [input, options] = fetch.mock.calls[0]!
  const url = new URL(String(input), 'http://local.invalid')
  expect(url.pathname).toBe('/api/v1/market/skills')
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    sourceCode: 'supply-quality', category: '数据 & 文档', q: 'R + D', cursor: 'A+/_=',
  })
  expect(options?.signal).toBe(signal)
})

test('plugin directory uses one catalog endpoint for official and repository plugins', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(success({ items: [], nextCursor: null, categories: [] }))
  vi.stubGlobal('fetch', fetch)

  await marketApi.pluginItems({})

  const url = new URL(String(fetch.mock.calls[0]?.[0]), 'http://local.invalid')
  expect(url.pathname).toBe('/api/v1/market/plugins')
  expect([...url.searchParams.keys()]).toEqual(['limit'])
})

test('plugin repository installations load by scope without reading skill installations', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => success({ items: [] }))
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal
  await marketApi.personalInstallations(signal, 'plugin')
  await marketApi.projectInstallations(signal, 'plugin')
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/v1/market/plugin-installations', '/api/v1/market/plugin-installations?scope=project',
  ])
})

test('market previews request the selected internal version and respect cancellation', async () => {
  const data = { commit: 'a'.repeat(40), directories: [], files: [{ path: 'SKILL.md', content: 'YWJj' }] }
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(success(data))
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal
  await expect(marketApi.marketSources('71', 4, signal)).resolves.toEqual(data)
  expect(fetch).toHaveBeenCalledWith('/api/v1/market/items/71/sources?version=4', expect.objectContaining({ signal }))
})

test('installed downloads bind the visible commit to the selected installation location', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => new Response('PK', {
    headers: { 'Content-Type': 'application/zip' },
  }))
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal
  const commit = 'e'.repeat(40)
  await marketApi.download('62', 1, signal, { projectId: '551', commit })
  await marketApi.download('62', 1, signal, { commit })
  const urls = fetch.mock.calls.map(([url]) => new URL(String(url), 'http://example.invalid'))
  expect(urls[0]?.pathname).toBe('/api/v1/market/items/62/installation/download')
  expect(Object.fromEntries(urls[0]!.searchParams)).toEqual({ projectId: '551', commit })
  expect(Object.fromEntries(urls[1]!.searchParams)).toEqual({ commit })
})

test('a changed market version aborts the archive download instead of saving an error response', async () => {
  const signal = new AbortController().signal
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
    success: false, error: { requestId: 'request', code: 'MARKET_ITEM_CHANGED', message: '版本已变更' },
  }, { status: 409 }))
  vi.stubGlobal('fetch', fetch)
  await expect(marketApi.download('62', 3, signal)).rejects.toMatchObject({ status: 409, code: 'MARKET_ITEM_CHANGED' })
  expect(fetch).toHaveBeenCalledWith('/api/v1/market/items/62/download?version=3', expect.objectContaining({ signal }))
})

test('personal and project installs retain both installed and latest versions', async () => {
  const row = { itemId: '62', title: '周报', summary: '每周总结', sourceCode: 'samples', sourceName: '示例', authorName: null,
    version: 1, latestVersion: 2, commit: 'a'.repeat(40), installedAt: '2026-12-10T10:00:00Z' }
  const project = { ...row, projectId: '81', projectName: '产品' }
  const signal = new AbortController().signal
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(success({ items: [row] }))
    .mockResolvedValueOnce(success({ items: [project] })).mockResolvedValueOnce(success(project))
    .mockResolvedValueOnce(success({ ...project, version: 2 }))
    .mockResolvedValueOnce(success({ commit: row.commit, directories: [], files: [] }))
  vi.stubGlobal('fetch', fetch)
  await expect(marketApi.personalInstallations(signal)).resolves.toEqual({ items: [row] })
  await expect(marketApi.projectInstallations(signal)).resolves.toEqual({ items: [project] })
  await expect(marketApi.install('62', 2, '81')).resolves.toEqual(project)
  await expect(marketApi.refresh('62', 2, '81')).resolves.toEqual({ ...project, version: 2 })
  expect(fetch).toHaveBeenLastCalledWith('/api/v1/market/items/62/installation/refresh?projectId=81', expect.objectContaining({ method: 'POST', body: JSON.stringify({ expectedVersion: 2 }) }))
  await expect(marketApi.installedSources('62', '81', signal)).resolves.toMatchObject({ commit: row.commit })
})

test('external removal submits the commit visible in the selected project', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(success({ id: '712' }))
  vi.stubGlobal('fetch', fetch)
  const commit = 'b'.repeat(40)
  await marketApi.uninstall('712', '9', commit)
  expect(fetch).toHaveBeenCalledWith('/api/v1/market/items/712/installation?projectId=9',
    expect.objectContaining({ method: 'DELETE', body: JSON.stringify({ expectedCommit: commit }) }))
})

test('repository writes pin the displayed version across replacement confirmation', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({
    success: false, error: { requestId: 'request', code: 'MARKET_ITEM_CHANGED', message: '版本已变更' },
  }, { status: 409 }))
  vi.stubGlobal('fetch', fetch)
  const replacementToken = 'c'.repeat(64)
  await expect(marketApi.install('12', 3, undefined, replacementToken)).rejects.toMatchObject({ code: 'MARKET_ITEM_CHANGED' })
  await expect(marketApi.refresh('12', 4, '5', replacementToken)).rejects.toMatchObject({ code: 'MARKET_ITEM_CHANGED' })
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    { expectedVersion: 3, replacementToken }, { expectedVersion: 4, replacementToken },
  ])
})

test('repository preview keeps the server compatibility verdict even for complete-looking files', async () => {
  const data = { commit: 'e'.repeat(40), directories: [], files: [], executable: false, compatibilityReason: 'SKILL_BODY_REQUIRED' }
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValue(success(data)))
  await expect(marketApi.marketSources('12', 3, new AbortController().signal)).resolves.toEqual(data)
})
