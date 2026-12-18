import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDownFromLine, Plus, Search } from 'lucide-react'
import { adminSystemSkillPageSchema, marketItemPageSchema, type MarketKind, type MarketItem, type MarketItemStatus, type RepositoryMarketSource } from '@agent-server/protocol'
import { SystemSkillActions, useSystemSkillChanges } from '../admin/SystemSkillActions'
import { adminRoot, packageLabel, systemCardState, systemPath, systemVersionLabel } from '../admin/system-skills'
import { Select } from '../../app/Select'
import { request } from '../../api/client'
import { useProjectRequest } from '../projects/queries'
import { MarketAdminPagination, MarketAdminSearch, MarketSelectPage, MarketSelectionActions, marketStatusLabels } from './MarketAdminDirectory'
import { MarketSkillBatchDialog, type CardBatchAction } from './MarketSkillBatchDialog'
import { canUnlistCard } from './market-skill-batch'

type Filters = { keyword: string; sourceCode: string; status: MarketItemStatus | '' }
const noFilters: Filters = { keyword: '', sourceCode: '', status: '' }
const timestamp = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false })

function MarketCardSearch({ title, sources, locked, apply }: {
  title: string; sources: RepositoryMarketSource[]; locked: boolean; apply: (filters: Filters) => void
}) {
  return <MarketAdminSearch label={title + '查询'} locked={locked} apply={fields => {
    apply({ keyword: String(fields.get('keyword') ?? '').trim(), sourceCode: String(fields.get('sourceCode') ?? ''),
      status: String(fields.get('status') ?? '') as Filters['status'] })
  }} reset={() => apply({ ...noFilters })}>
    <label>关键词<span className="search-field">
      <Search size={16} aria-hidden="true" />
      <input type="search" name="keyword" maxLength={120} placeholder="搜索代号、标题、简介、作者或标签" />
    </span></label>
    <label>来源<Select name="sourceCode" defaultValue="">
      <option value="">全部来源</option>
      {sources.map(source => <option key={source.sourceCode} value={source.sourceCode}>
        {source.name}{source.enabled ? '' : '（已停用）'}
      </option>)}
    </Select></label>
    <label>上架状态<Select name="status" defaultValue="">
      <option value="">全部状态</option>
      {Object.entries(marketStatusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </Select></label>
  </MarketAdminSearch>
}

export function MarketAdminCards({ kind, revision, sources, sourceStatus, busy, canCreate, create, inspect, renderActions, onBatchNotice }: {
  kind: MarketKind; revision: number; sources: RepositoryMarketSource[]; sourceStatus: ReactNode; busy: boolean; canCreate: boolean
  onBatchNotice: (message: string) => void
  create: () => void; inspect: (item: MarketItem) => void; renderActions: (item: MarketItem, loading: boolean, systemAction?: ReactNode) => ReactNode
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
    const result = await request(adminRoot(kind) + '/items?' + params, marketItemPageSchema, { signal })
    if (!signal.aborted) lastPage.current = { query, page: result.page }
    return result
  }, [query, kind])
  const noun = packageLabel[kind]
  const title = '市场' + noun + '列表'
  const cards = useProjectRequest(load, '加载' + title + '失败。', revision)
  const rows = cards.data?.items
  const loadSystem = useCallback((signal: AbortSignal) => {
    const ids = rows?.filter(item => item.pluginCode || item.skillCode).map(item => item.id)
    if (!ids?.length) return Promise.resolve({ items: [], total: 0 })
    return request(systemPath(kind) + '?itemIds=' + ids.join(','), adminSystemSkillPageSchema, { signal, cache: 'no-store' })
  }, [rows, kind])
  const system = useProjectRequest(loadSystem, '加载系统安装状态失败。', 0, !!rows?.length)
  const { review: reviewSystem, dialog } = useSystemSkillChanges(cards.reload, onBatchNotice, kind)
  const page = cards.data?.page ?? query.page
  const table = useRef<HTMLDivElement>(null)
  const [checked, setChecked] = useState<string[]>([])
  const [batch, setBatch] = useState<{ action: CardBatchAction; targets: MarketItem[] }>()
  const selected = cards.data?.items.filter(item => checked.includes(item.id)) ?? []
  const locked = busy || cards.loading

  useLayoutEffect(() => {
    setChecked([])
    if (table.current) table.current.scrollTop = 0
  }, [query, page])
  useLayoutEffect(() => {
    const rows = cards.data?.items
    if (rows) setChecked(ids => ids.length ? ids.filter(id => rows.some(item => item.id === id)) : ids)
  }, [cards.data])

  function review(action: CardBatchAction) {
    onBatchNotice('')
    setBatch({ action, targets: selected })
  }

  return <section className="admin-market-directory" aria-label={title}>
    <MarketCardSearch title={title} sources={sources} locked={busy} apply={filters => setQuery(previous => ({ ...previous, filters, page: 1 }))} />
    <div className="admin-market-toolbar">
      <button type="button" className="solid-button" disabled={!canCreate} onClick={create}>
        <Plus size={16} aria-hidden="true" />新建卡片
      </button>
      {sourceStatus}
      <MarketSelectionActions count={selected.length} locked={locked} remove={() => review('delete')}>
        <button type="button" className="market-admin-button" disabled={locked || !selected.some(canUnlistCard)}
          onClick={() => review('unlist')}>
          <ArrowDownFromLine size={15} aria-hidden="true" />下架
        </button>
      </MarketSelectionActions>
    </div>
    {system.error && <p role="alert">{system.error} <button type="button" className="text-button" onClick={system.reload}>重试</button></p>}
    <div ref={table} className="admin-market-table-scroll" role="region" aria-label={noun + '列表'} tabIndex={0} aria-busy={cards.loading}>
      <table className="admin-market-table market-source-table market-skill-table" aria-label={title}>
        <thead><tr>
          <th scope="col"><MarketSelectPage count={selected.length} total={cards.data?.items.length ?? 0} locked={locked}
            select={all => setChecked(all && cards.data ? cards.data.items.map(item => item.id) : [])} /></th>
          <th scope="col">{noun}代号</th><th scope="col">{noun}名称</th>
          <th scope="col">来源</th><th scope="col">分类</th>
          <th scope="col">上架状态</th><th scope="col">系统安装状态</th>
          <th scope="col">上架时间</th><th scope="col">操作</th>
        </tr></thead>
        <tbody>
          {cards.data?.items.map(item => {
            const code = item.kind === 'plugin' ? item.pluginCode : item.skillCode
            const state = system.data && code ? systemCardState(system.data.items, code, item.id) : undefined
            const details = <button type="button" className="admin-market-title text-button" aria-haspopup="dialog"
              disabled={locked} onClick={() => inspect(item)}>{code ? <code>{code}</code> : item.title}</button>
            return <tr key={item.id} className={checked.includes(item.id) ? 'market-source-selected' : undefined}>
              <td><input className="market-source-check" type="checkbox" aria-label={'选择 ' + item.title} disabled={locked}
                checked={checked.includes(item.id)} onChange={event => setChecked(event.target.checked
                  ? [...checked, item.id] : checked.filter(id => id !== item.id))} /></td>
              <td>{code ? details : '—'}
                {item.version && <p className="admin-market-code">v{item.version}</p>}
              </td>
              <th scope="row">{code ? item.title : details}</th>
              <td>{item.sourceName}</td>
              <td>{item.category ?? '—'}</td>
              <td><span className={'admin-market-status' + (item.status === 'published' ? ' admin-market-status-active' : '')}>
                {marketStatusLabels[item.status]}
              </span></td>
              <td>{state ? systemVersionLabel(state, item.id) : system.loading ? '读取中…' : '—'}</td>
              <td>{item.publishedAt ? <time dateTime={item.publishedAt}>{timestamp.format(new Date(item.publishedAt))}</time> : '—'}</td>
              <td>{renderActions(item, cards.loading, state && item.status === 'published' &&
                <SystemSkillActions item={state} view="shortcut" disabled={locked || system.loading} review={reviewSystem} />)}</td>
            </tr>
          })}
          {!cards.data?.items.length && <tr><td colSpan={9} className="admin-market-table-message">
            {cards.loading ? <span role="status">正在加载卡片…</span> : cards.error ? <span role="alert">{cards.error}{' '}
              <button type="button" className="text-button" onClick={cards.reload}>重试</button></span> : '暂无符合条件的卡片'}
          </td></tr>}
        </tbody>
      </table>
    </div>
    <MarketAdminPagination label={title + '分页'} total={cards.data?.total} page={page} pageSize={query.pageSize} filters={query.filters}
      disabled={busy || !cards.data || cards.loading}
      selectPage={next => {
        if (next !== page) setQuery(previous => ({ ...previous, page: next }))
      }}
      selectPageSize={pageSize => setQuery(previous => ({ ...previous, pageSize, page: 1 }))} />
    {dialog}
    {batch && <MarketSkillBatchDialog {...batch} close={() => setBatch(undefined)} complete={result => {
      setChecked(result?.checked ?? [])
      if (result?.notice) onBatchNotice(result.notice)
      if (!result || result.notice) setBatch(undefined)
      cards.reload()
    }} />}
  </section>
}
