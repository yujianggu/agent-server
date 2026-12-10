import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Plus, Search } from 'lucide-react'
import type { MarketSource, MarketSources, RepositoryMarketSource } from '@agent-server/protocol'
import { MarketAdminPagination, MarketAdminSearch } from './MarketAdminDirectory'

const emptyFilters = { keyword: '', type: '', status: '' }

function matches(source: MarketSource, { keyword, type, status }: typeof emptyFilters) {
  return (!type || source.sourceType === type)
    && (!status || (source.enabled ? 'enabled' : 'disabled') === status)
    && (!keyword || [source.name, source.sourceCode, source.repoUrl].some(value => value?.toLowerCase().includes(keyword)))
}

export function MarketAdminSources({ sources, busy, create, renderActions }: {
  sources: { data?: MarketSources; loading: boolean; error: string; reload: () => void }
  busy: boolean; create: () => void; renderActions: (source: RepositoryMarketSource) => ReactNode
}) {
  const [filters, setFilters] = useState(emptyFilters)
  const [requestedPage, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const table = useRef<HTMLDivElement>(null)
  const filtered = sources.data?.sources.filter(source => matches(source, filters)) ?? []
  const page = Math.min(requestedPage, Math.max(1, Math.ceil(filtered.length / pageSize)))
  const offset = (page - 1) * pageSize

  useEffect(() => {
    if (sources.data && !sources.loading && page < requestedPage) setPage(page)
  }, [page, requestedPage, sources.data, sources.loading])
  useLayoutEffect(() => {
    if (table.current) table.current.scrollTop = 0
  }, [filters, page, pageSize])

  function apply(filters: typeof emptyFilters) {
    setFilters(filters)
    setPage(1)
  }

  return <section className="admin-market-directory" aria-label="技能市场来源管理">
    <MarketAdminSearch label="来源配置查询" locked={busy} apply={fields => apply({
      keyword: String(fields.get('keyword') ?? '').trim().toLowerCase(),
      type: String(fields.get('type') ?? ''), status: String(fields.get('status') ?? ''),
    })} reset={() => apply({ ...emptyFilters })}>
      <label>关键词<span className="search-field">
        <Search size={16} aria-hidden="true" />
        <input type="search" name="keyword" maxLength={120} placeholder="搜索名称、编码或仓库地址" />
      </span></label>
      <label>来源类型<select name="type" defaultValue="">
        <option value="">全部类型</option>
        <option value="official">官方来源</option>
        <option value="repository">仓库来源</option>
      </select></label>
      <label>状态<select name="status" defaultValue="">
        <option value="">全部状态</option>
        <option value="enabled">已启用</option>
        <option value="disabled">已停用</option>
      </select></label>
    </MarketAdminSearch>
    <div className="admin-market-toolbar">
      <button type="button" className="solid-button" disabled={busy} onClick={create}>
        <Plus size={16} aria-hidden="true" />添加仓库来源
      </button>
    </div>
    <div ref={table} className="admin-market-table-scroll" role="region" aria-label="来源列表" tabIndex={0} aria-busy={sources.loading}>
      <table className="admin-market-table" aria-label="来源配置">
        <thead><tr>
          <th scope="col">序号</th><th scope="col">来源名称</th><th scope="col">来源编码</th><th scope="col">来源类型</th>
          <th scope="col">仓库地址</th><th scope="col">默认分支</th><th scope="col">状态</th><th scope="col">操作</th>
        </tr></thead>
        <tbody>
          {filtered.slice(offset, offset + pageSize).map((source, index) => <tr key={source.sourceCode}>
            <td>{offset + index + 1}</td>
            <th scope="row">{source.name}</th>
            <td><code>{source.sourceCode}</code></td>
            <td>{source.sourceType === 'official' ? '官方来源' : source.gitProvider === 'github' ? 'GitHub 仓库' : 'GitLab 仓库'}</td>
            <td className="admin-market-source-address">{source.repoUrl ?? '—'}</td>
            <td>{source.defaultBranch ?? '—'}</td>
            <td><span className={'admin-market-status' + (source.enabled ? ' admin-market-status-active' : '')}>
              {source.enabled ? '已启用' : '已停用'}
            </span></td>
            <td>{source.sourceType === 'repository' ? renderActions(source) : <span className="market-admin-hint">只读</span>}</td>
          </tr>)}
          {filtered.length === 0 && <tr><td colSpan={8} className="admin-market-table-message">
            {sources.loading ? <span role="status">正在加载来源…</span> : sources.error ? <span role="alert">{sources.error}{' '}
              <button type="button" className="text-button" onClick={sources.reload}>重试</button></span> : '暂无符合条件的来源'}
          </td></tr>}
        </tbody>
      </table>
    </div>
    <MarketAdminPagination label="来源配置分页" total={sources.data ? filtered.length : undefined} page={page} pageSize={pageSize} filters={filters}
      disabled={busy || sources.loading || !sources.data} selectPage={setPage} selectPageSize={size => { setPageSize(size); setPage(1) }} />
  </section>
}
