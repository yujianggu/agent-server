import { afterEach, expect, test, vi } from 'vitest'
import { advanceSessionRevision } from '../src/api/client'
import { deleteMarketSources } from '../src/features/plugins/market-source-delete'

afterEach(() => vi.unstubAllGlobals())

const success = (sourceCode: string) => Response.json({ success: true, data: { sourceCode } })

test('source deletion reports each failure without dropping other selected sources', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ error: { code: 'MARKET_SOURCE_IN_USE', requestId: 'test', message: '来源被引用' } }, { status: 409 }))
    .mockResolvedValueOnce(success('empty'))
    .mockRejectedValueOnce(new Error('offline'))
  vi.stubGlobal('fetch', fetch)
  const failures = await deleteMarketSources(['linked', 'empty', 'unreachable'])
  expect([...failures.keys()]).toEqual(['linked', 'unreachable'])
  expect(failures.get('linked')).toBe('来源被引用')
  expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual(
    ['linked', 'empty', 'unreachable'].map(code => ['/api/v1/admin/market/sources/' + code, 'DELETE']))
})

test('source deletion stops when the active session changes', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => {
    advanceSessionRevision()
    return success('first')
  })
  vi.stubGlobal('fetch', fetch)
  await deleteMarketSources(['first', 'second'])
  expect(fetch).toHaveBeenCalledTimes(1)
})
