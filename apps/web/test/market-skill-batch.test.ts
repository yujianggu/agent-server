import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MarketSkillBatchDialog } from '../src/features/plugins/MarketSkillBatchDialog'
import { afterEach, expect, test, vi } from 'vitest'
import { createMarketItemSchema, type MarketItem } from '@agent-server/protocol'
import { advanceSessionRevision } from '../src/api/client'
import { deleteMarketCards, cardDeletionReason, unlistMarketCards } from '../src/features/plugins/market-skill-batch'

const fields = createMarketItemSchema.parse({ kind: 'skill', sourceCode: 'reports', title: '日报', summary: '整理记录' })
const card = (id: string): MarketItem => ({ ...fields, id, sourceName: '团队仓库', skillCode: 'report-' + id,
  browseUrl: 'https://github.com/example/reports', publishedAt: null, deletionBlocker: null, installationCount: 0 })
const success = (id: string) => Response.json({ success: true, data: { id } })
const failure = (status: number, code: string) => Response.json({
  error: { code, requestId: 'test', message: '卡片已变更' },
}, { status })

afterEach(() => vi.unstubAllGlobals())

test('only confirmed eligible skill cards are deleted with the reviewed fields', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(success('1'))
  vi.stubGlobal('fetch', fetch)
  const unknown = { ...card('2'), deletionBlocker: undefined }
  const used = { ...card('3'), deletionBlocker: 'installed' as const, installationCount: 2 }
  const published = { ...card('4'), status: 'published' as const }
  expect(cardDeletionReason(unknown)).toContain('核实')
  expect(cardDeletionReason(used)).toContain('卸载')
  expect(cardDeletionReason(published)).toContain('下架')
  expect(cardDeletionReason({ ...card('5'), deletionBlocker: 'pending' })).toContain('Git')
  expect(cardDeletionReason({ ...card('6'), deletionBlocker: 'sync' })).toContain('同步')
  expect(await deleteMarketCards([unknown, used, published, card('1')])).toEqual(new Map())
  expect(fetch).toHaveBeenCalledTimes(1)
  const [url, init] = fetch.mock.calls[0]!
  expect([url, init?.method]).toEqual(['/api/v1/admin/skills/items/1', 'DELETE'])
  expect(JSON.parse(String(init?.body))).toEqual({
    sourceCode: 'reports', skillCode: 'report-1', title: '日报', status: 'draft', expectedVersion: null,
    repoPath: '', repoPathType: 'directory', repoRef: null, repoRefType: null,
  })
})

test('deletion distinguishes conflicts, lost responses, mismatched IDs and skipped requests', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(failure(409, 'MARKET_ITEM_CHANGED'))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(success('77'))
    .mockResolvedValueOnce(success('4'))
    .mockResolvedValueOnce(failure(403, 'FORBIDDEN'))
  vi.stubGlobal('fetch', fetch)
  const result = await deleteMarketCards(['1', '2', '3', '4', '5', '6'].map(card))
  expect(result?.get('1')).toContain('卡片已变更')
  expect(result?.get('2')).toContain('结果未确认')
  expect(result?.get('3')).toContain('结果未确认')
  expect(result?.has('4')).toBe(false)
  expect(result?.get('5')).toContain('无权')
  expect(result?.get('6')).toContain('未执行')
  expect(fetch).toHaveBeenCalledTimes(5)
})

test('account changes stop deletion and discard results', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => {
    advanceSessionRevision()
    return success('1')
  })
  vi.stubGlobal('fetch', fetch)
  expect(await deleteMarketCards([card('1'), card('2')])).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('synced card review explains the exclusion and sends the displayed internal version', async () => {
  const synced: MarketItem = { ...card('7'), syncManaged: true, version: 3, repoRefType: 'tag', repoRef: 'stable' }
  const installed: MarketItem = { ...card('8'), deletionBlocker: 'installed', installationCount: 1 }
  const html = renderToStaticMarkup(createElement(MarketSkillBatchDialog, {
    action: 'delete', targets: [synced, installed], close: () => {}, complete: () => {},
  }))
  expect(html).toContain('来源排除名单')
  expect(html).toContain('下一次成功同步')
  expect(html).toContain('v3')
  expect(html).toContain('标签 stable')
  expect(html).toContain('请先卸载')
  expect(html).toContain('确认删除 1 张技能卡片')
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(success('7'))
  vi.stubGlobal('fetch', fetch)
  await deleteMarketCards([synced, installed])
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toMatchObject({ expectedVersion: 3 })
})

const published = (id: string): MarketItem => ({
  ...card(id), status: 'published', publishedAt: '2026-12-16T00:00:00.000Z', deletionBlocker: 'published',
})
const unlisted = (id: string) => ({ ...published(id), status: 'unlisted' as const })

test('unlisting reviews only published skills and patches their status without deleting any cards', async () => {
  const targets = [card('1'), published('2'), unlisted('3'), { ...published('4'), installationCount: 2 }]
  const html = renderToStaticMarkup(createElement(MarketSkillBatchDialog, {
    action: 'unlist', targets, close: () => {}, complete: () => {},
  }))
  expect(html).toContain('确认下架 2 张技能卡片')
  expect(html).toContain('已安装')
  expect(html).not.toContain('删除无法撤销')
  expect(html).not.toContain('请先卸载')
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async url => Response.json({
    success: true, data: unlisted(String(url).split('/').at(-1)!),
  }))
  vi.stubGlobal('fetch', fetch)
  expect(await unlistMarketCards(targets)).toEqual(new Map())
  expect(fetch.mock.calls.map(([url, init]) => [url, init?.method, JSON.parse(String(init?.body))])).toEqual(
    ['2', '4'].map(id => ['/api/v1/admin/skills/items/' + id, 'PATCH', {
      status: 'unlisted', expected: {
        sourceCode: 'reports', skillCode: 'report-' + id, title: '日报', status: 'published', expectedVersion: null,
        repoPath: '', repoPathType: 'directory', repoRef: null, repoRefType: null,
      },
    }]))
})

test('unlisting checks the response and stops on permission loss', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ success: true, data: published('1') }))
    .mockResolvedValueOnce(failure(409, 'MARKET_ITEM_CHANGED'))
    .mockResolvedValueOnce(failure(403, 'FORBIDDEN'))
  vi.stubGlobal('fetch', fetch)
  const failures = await unlistMarketCards(['1', '2', '3', '4'].map(published))
  expect(failures?.get('1')).toContain('下架结果未确认')
  expect(failures?.get('2')).toContain('已变更')
  expect(failures?.get('3')).toContain('无权')
  expect(failures?.get('4')).toContain('未执行下架')
  expect(fetch).toHaveBeenCalledTimes(3)
})

test('plugin cards use reviewed plugin identity and version in both actions including legacy links', async () => {
  const plugin: MarketItem = { ...published('7'), kind: 'plugin', skillCode: null,
    pluginCode: 'report-tools', version: 3, syncManaged: true }
  const draft: MarketItem = { ...card('8'), kind: 'plugin', skillCode: null, pluginCode: null }
  const targets = [plugin, draft]
  const html = renderToStaticMarkup(createElement(MarketSkillBatchDialog, {
    action: 'delete', targets, close: () => {}, complete: () => {},
  }))
  expect(html).toContain('确认删除 1 张插件卡片')
  expect(html).toContain('report-tools')
  expect(html).toContain('请先下架')
  expect(html).not.toContain('技能')
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ success: true, data: { ...plugin, status: 'unlisted' } }))
    .mockResolvedValueOnce(success('8'))
  vi.stubGlobal('fetch', fetch)
  expect(await unlistMarketCards(targets)).toEqual(new Map())
  expect(await deleteMarketCards(targets)).toEqual(new Map())
  expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    ['/api/v1/admin/plugins/items/7', 'PATCH'], ['/api/v1/admin/plugins/items/8', 'DELETE'],
  ])
  const [unlist, remove] = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
  expect(unlist.expected).toMatchObject({ pluginCode: 'report-tools', expectedVersion: 3 })
  expect(remove).toMatchObject({ pluginCode: null, expectedVersion: null })
  expect(unlist.expected).not.toHaveProperty('skillCode')
  expect(remove).not.toHaveProperty('skillCode')
})
