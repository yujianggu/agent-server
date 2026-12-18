import { expect, test, vi } from 'vitest'
import { createMarketPageLoader } from '../src/features/plugins/market-pages'

const signal = new AbortController().signal

test('refresh reloads the visible pages with fresh cursors, an independent filter starts on page one', async () => {
  let revision = 0
  const load = vi.fn(async (cursor?: string) => {
    const page = cursor ? Number(cursor.split('/')[1]) : 1
    return { items: [revision + '/' + page], nextCursor: revision + '/' + (page + 1) }
  })
  const pages = createMarketPageLoader(load)
  await pages(undefined, signal)
  await pages('0/2', signal)
  await pages('0/3', signal)
  revision++
  expect(await pages(undefined, signal)).toEqual({ items: ['1/1', '1/2', '1/3'], nextCursor: '1/4' })
  expect(load.mock.calls.map(([cursor]) => cursor)).toEqual([undefined, '0/2', '0/3', undefined, '1/2', '1/3'])
  expect(await createMarketPageLoader(load)(undefined, signal)).toEqual({ items: ['1/1'], nextCursor: '1/2' })
})

test('a failed refresh can be retried at the same depth, a shorter listing resets the depth', async () => {
  let short = false
  let failure = false
  const load = createMarketPageLoader(async cursor => {
    if (failure && cursor) throw new Error('load failure')
    return { items: [cursor ?? 'start'], nextCursor: short || cursor ? null : 'end' }
  })
  await load(undefined, signal)
  await load('end', signal)
  failure = true
  await expect(load(undefined, signal)).rejects.toThrow('load failure')
  failure = false
  expect((await load(undefined, signal)).items).toEqual(['start', 'end'])
  short = true
  expect((await load(undefined, signal)).items).toEqual(['start'])
  short = false
  expect((await load(undefined, signal)).items).toEqual(['start'])
})

test('failed and cancelled requests for more pages do not increase the next refresh depth', async () => {
  const load = createMarketPageLoader(async cursor => {
    if (cursor === 'failed') throw new Error('failed')
    return { items: [cursor ?? 'first'], nextCursor: 'next' }
  })
  await load(undefined, signal)
  await expect(load('failed', signal)).rejects.toThrow('failed')
  await expect(load('next', AbortSignal.abort())).rejects.toThrow()
  expect((await load(undefined, signal)).items).toEqual(['first'])
})
