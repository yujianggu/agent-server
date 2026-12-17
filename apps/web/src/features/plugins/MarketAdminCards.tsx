import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDownFromLine, Plus, Search } from 'lucide-react'
import { adminSystemSkillPageSchema, marketItemPageSchema, type MarketKind, type MarketItem, type MarketItemStatus, type RepositoryMarketSource } from '@agent-server/protocol'
import { SystemSkillActions, useSystemSkillChanges } from '../admin/SystemSkillActions'
import { systemCardState, systemSkillsPath, systemVersionLabel } from '../admin/system-skills'
import { request } from '../../api/client'
import { useProjectRequest } from '../projects/queries'
import { MarketAdminPagination, MarketAdminSearch, MarketSelectPage, MarketSelectionActions, marketStatusLabels } from './MarketAdminDirectory'
import { MarketSkillBatchDialog, type SkillBatchAction } from './MarketSkillBatchDialog'
import { canUnlistSkill } from './market-skill-batch'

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
    const result = await request('/admin/' + kind + 's/items?' + params, marketItemPageSchema, { signal })
    if (!signal.aborted) lastPage.current = { query, page: result.page }
    return result
  }, [query, kind])
  const skills = kind === 'skill'
  const title = skills ? '市场技能列表' : '市场卡片'
  const cards = useProjectRequest(load, '加载' + title + '失败。', revision)
  const rows = skills ? cards.data?.items : undefined
  const loadSystem = useCallback((signal: AbortSignal) => request(systemSkillsPath + '?itemIds=' +
    rows?.map(item => item.id).join(','), adminSystemSkillPageSchema, { signal, cache: 'no-store' }), [rows])
  const system = useProjectRequest(loadSystem, '加载系统安装状态失败。', 0, !!rows?.length)
  const { review: reviewSystem, dialog } = useSystemSkillChanges(cards.reload, onBatchNotice)
  const page = cards.data?.page ?? query.page
  const table = useRef<HTMLDivElement>(null)
  const [checked, setChecked] = useState<string[]>([])
  const [batch, setBatch] = useState<{ action: SkillBatchAction; targets: MarketItem[] }>()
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

  function review(action: SkillBatchAction) {
    onBatchNotice('')
    setBatch({ action, targets: selected })
  }

  return <section className="admin-market-directory" aria-label={skills ? title : '插件市场卡片管理'}>
    <MarketCardSearch title={title} sources={sources} locked={busy} apply={filters => setQuery(previous => ({ ...previous, filters, page: 1 }))} />
    <div className="admin-market-toolbar">
      <button type="button" className="solid-button" disabled={!canCreate} onClick={create}>
        <Plus size={16} aria-hidden="true" />新建卡片
      </button>
      {sourceStatus}
      {skills && <MarketSelectionActions count={selected.length} locked={locked} remove={() => review('delete')}>
        <button type="button" className="market-admin-button" disabled={locked || !selected.some(canUnlistSkill)}
          onClick={() => review('unlist')}>
          <ArrowDownFromLine size={15} aria-hidden="true" />下架
        </button>
      </MarketSelectionActions>}
    </div>
    {system.error && <p role="alert">{system.error} <button type="button" className="text-button" onClick={system.reload}>重试</button></p>}
    <div ref={table} className="admin-market-table-scroll" role="region" aria-label={skills ? '技能列表' : '卡片列表'} tabIndex={0} aria-busy={cards.loading}>
      <table className={'admin-market-table' + (skills ? ' market-source-table market-skill-table' : '')} aria-label={title}>
        <thead><tr>
          {skills ? <>
            <th scope="col"><MarketSelectPage count={selected.length} total={cards.data?.items.length ?? 0} locked={locked}
              select={all => setChecked(all && cards.data ? cards.data.items.map(item => item.id) : [])} /></th>
            <th scope="col">技能代号</th><th scope="col">技能名称</th>
          </> : <><th scope="col">序号</th><th scope="col">插件名称</th></>}
          <th scope="col">来源</th><th scope="col">分类</th>
          <th scope="col">上架状态</th>{skills && <th scope="col">系统安装状态</th>}
          <th scope="col">上架时间</th><th scope="col">操作</th>
        </tr></thead>
        <tbody>
          {cards.data?.items.map((item, index) => {
            const state = system.data && item.skillCode ? systemCardState(system.data.items, item.skillCode, item.id) : undefined
            return <tr key={item.id} className={checked.includes(item.id) ? 'market-source-selected' : undefined}>
              {skills ? <>
                <td><input className="market-source-check" type="checkbox" aria-label={'选择 ' + item.title} disabled={locked}
                  checked={checked.includes(item.id)} onChange={event => setChecked(event.target.checked
                    ? [...checked, item.id] : checked.filter(id => id !== item.id))} /></td>
                <td><button type="button" className="admin-market-title text-button" aria-haspopup="dialog" disabled={locked}
                  onClick={() => inspect(item)}><code>{item.skillCode}</code></button>
                  {item.version && <p className="admin-market-code">v{item.version}</p>}
                </td>
                <th scope="row">{item.title}</th>
              </> : <>
                <td>{(page - 1) * query.pageSize + index + 1}</td>
                <th scope="row">
                  <button type="button" className="admin-market-title text-button" disabled={locked}
                    onClick={() => inspect(item)}>{item.title}</button>
                  {item.pluginCode && <p className="admin-market-code">代号 <code>{item.pluginCode}</code>{item.version && <> · v{item.version}</>}</p>}
                </th>
              </>}
              <td>{item.sourceName}</td>
              <td>{item.category ?? '—'}</td>
              <td><span className={'admin-market-status' + (item.status === 'published' ? ' admin-market-status-active' : '')}>
                {marketStatusLabels[item.status]}
              </span></td>
              {skills && <td>{state ? systemVersionLabel(state, item.id) : system.loading ? '读取中…' : '—'}</td>}
              <td>{item.publishedAt ? <time dateTime={item.publishedAt}>{timestamp.format(new Date(item.publishedAt))}</time> : '—'}</td>
              <td>{renderActions(item, cards.loading, state && item.status === 'published' &&
                <SystemSkillActions item={state} view="shortcut" disabled={locked || system.loading} review={reviewSystem} />)}</td>
            </tr>
          })}
          {!cards.data?.items.length && <tr><td colSpan={skills ? 9 : 7} className="admin-market-table-message">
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
