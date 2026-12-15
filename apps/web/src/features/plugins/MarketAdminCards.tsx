import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Plus, Search } from 'lucide-react'
import { marketItemPageSchema, type MarketKind, type MarketItem, type MarketItemStatus, type RepositoryMarketSource } from '@agent-server/protocol'
import { request } from '../../api/client'
import { useProjectRequest } from '../projects/queries'
import { MarketAdminPagination, MarketAdminSearch } from './MarketAdminDirectory'

export const marketStatusLabels = { draft: '草稿', published: '已上架', unlisted: '已下架' } as const

type Filters = { keyword: string; sourceCode: string; status: MarketItemStatus | '' }
const noFilters: Filters = { keyword: '', sourceCode: '', status: '' }
const timestamp = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false })

function MarketCardSearch({ sources, locked, apply }: {
  sources: RepositoryMarketSource[]; locked: boolean; apply: (filters: Filters) => void
}) {
  return <MarketAdminSearch label="市场卡片查询" locked={locked} apply={fields => {
    apply({ keyword: String(fields.get('keyword') ?? '').trim(), sourceCode: String(fields.get('sourceCode') ?? ''),
      status: String(fields.get('status') ?? '') as Filters['status'] })
  }} reset={() => apply({ ...noFilters })}>
    <label>关键词<span className="search-field">
      <Search size={16} aria-hidden="true" />
      <input type="search" name="keyword" maxLength={120} placeholder="搜索代号、标题、简介、作者或标签" />
    </span></label>
    <label>来源<select name="sourceCode" defaultValue="">
      <option value="">全部来源</option>
      {sources.map(source => <option key={source.sourceCode} value={source.sourceCode}>
        {source.name}{source.enabled ? '' : '（已停用）'}
      </option>)}
    </select></label>
    <label>上架状态<select name="status" defaultValue="">
      <option value="">全部状态</option>
      {Object.entries(marketStatusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
  </MarketAdminSearch>
}

export function MarketAdminCards({ kind, revision, sources, sourceStatus, busy, canCreate, create, preview, renderActions }: {
  kind: MarketKind; revision: number; sources: RepositoryMarketSource[]; sourceStatus: ReactNode; busy: boolean; canCreate: boolean
  create: () => void; preview: (item: MarketItem) => void; renderActions: (item: MarketItem, loading: boolean) => ReactNode
}) {
  const [query, setQuery] = useState({ filters: noFilters, page: 1, pageSize: 20 })
  const lastPage = useRef<{ query: typeof query; page: number }>(null)
  const load = useCallback(async (signal: AbortSignal) => {
    const { filters, pageSize } = query
    const previous = lastPage.current
    const page = previous?.query === query ? previous.page : query.page
    const params = new URLSearchParams({ kind, page: String(page), limit: String(pageSize) })
    if (filters.keyword) params.set('q', filters.keyword)
    if (filters.sourceCode) params.set('sourceCode', filters.sourceCode)
    if (filters.status) params.set('status', filters.status)
    const result = await request('/admin/' + kind + 's/items?' + params, marketItemPageSchema, { signal })
    if (!signal.aborted) lastPage.current = { query, page: result.page }
    return result
  }, [query, kind])
  const cards = useProjectRequest(load, '加载市场卡片失败。', revision)
  const page = cards.data?.page ?? query.page
  const noun = kind === 'plugin' ? '插件' : '技能'

  return <section className="admin-market-directory" aria-label={noun + '市场卡片管理'}>
    <MarketCardSearch sources={sources} locked={busy} apply={filters => setQuery(previous => ({ ...previous, filters, page: 1 }))} />
    <div className="admin-market-toolbar">
      <button type="button" className="solid-button" disabled={!canCreate} onClick={create}>
        <Plus size={16} aria-hidden="true" />新建卡片
      </button>
      {sourceStatus}
    </div>
    <div className="admin-market-table-scroll" role="region" aria-label="卡片列表" tabIndex={0} aria-busy={cards.loading}>
      <table className="admin-market-table" aria-label="市场卡片">
        <thead><tr>
          <th scope="col">序号</th><th scope="col">{noun}名称</th><th scope="col">来源</th><th scope="col">分类</th>
          <th scope="col">上架状态</th><th scope="col">上架时间</th><th scope="col">操作</th>
        </tr></thead>
        <tbody>
          {cards.data?.items.map((item, index) => <tr key={item.id}>
            <td>{(page - 1) * query.pageSize + index + 1}</td>
            <th scope="row">
              <button type="button" className="admin-market-title text-button" disabled={busy || cards.loading}
                onClick={() => preview(item)}>{item.title}</button>
              {(item.pluginCode || item.skillCode) && <p className="admin-market-code">代号 <code>{item.pluginCode || item.skillCode}</code>{item.version && <> · v{item.version}</>}</p>}
            </th>
            <td>{item.sourceName}</td>
            <td>{item.category ?? '—'}</td>
            <td><span className={'admin-market-status' + (item.status === 'published' ? ' admin-market-status-active' : '')}>
              {marketStatusLabels[item.status]}
            </span></td>
            <td>{item.publishedAt ? <time dateTime={item.publishedAt}>{timestamp.format(new Date(item.publishedAt))}</time> : '—'}</td>
            <td>{renderActions(item, cards.loading)}</td>
          </tr>)}
          {!cards.data?.items.length && <tr><td colSpan={7} className="admin-market-table-message">
            {cards.loading ? <span role="status">正在加载卡片…</span> : cards.error ? <span role="alert">{cards.error}{' '}
              <button type="button" className="text-button" onClick={cards.reload}>重试</button></span> : '暂无符合条件的卡片'}
          </td></tr>}
        </tbody>
      </table>
    </div>
    <MarketAdminPagination label="市场卡片分页" total={cards.data?.total} page={page} pageSize={query.pageSize} filters={query.filters}
      disabled={busy || !cards.data || cards.loading}
      selectPage={next => {
        if (next !== page) setQuery(previous => ({ ...previous, page: next }))
      }}
      selectPageSize={pageSize => setQuery(previous => ({ ...previous, pageSize, page: 1 }))} />
  </section>
}
