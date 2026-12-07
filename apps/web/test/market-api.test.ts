import { afterEach, expect, test, vi } from 'vitest'
import { marketApi } from '../src/features/plugins/market-api'

const success = (data: object) => new Response(JSON.stringify({ success: true, data }))

afterEach(() => vi.unstubAllGlobals())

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

  await marketApi.items({ kind: 'skill', sourceCode: 'supply-quality', category: '数据 & 文档', q: 'R + D', cursor: 'A+/_=' }, signal)

  const [input, options] = fetch.mock.calls[0]!
  const url = new URL(String(input), 'http://local.invalid')
  expect(url.pathname).toBe('/api/v1/market/items')
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    kind: 'skill', sourceCode: 'supply-quality', category: '数据 & 文档', q: 'R + D', cursor: 'A+/_=',
  })
  expect(options?.signal).toBe(signal)
})

test('unfiltered directory requests carry only the marketplace kind and optional page size', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(success({ items: [], nextCursor: null, categories: [] }))
  vi.stubGlobal('fetch', fetch)

  await marketApi.items({ kind: 'plugin' })

  const url = new URL(String(fetch.mock.calls[0]?.[0]), 'http://local.invalid')
  expect([...url.searchParams.keys()].filter(key => key !== 'limit')).toEqual(['kind'])
})
