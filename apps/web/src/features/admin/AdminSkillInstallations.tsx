import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { adminSkillInstallationsSchema, type AdminSkillInstallation } from '@agent-server/protocol'
import { Search } from 'lucide-react'
import { request } from '../../api/client'
import { Modal } from '../../app/Modal'
import { MarketAdminPagination, MarketAdminSearch } from '../plugins/MarketAdminDirectory'
import { syncTime } from '../plugins/market-sync-format'
import { useProjectRequest } from '../projects/queries'
import './admin-skill-installations.css'

export const skillInstallationsPath = '/admin/skills/installations'
const sources = { mine: '我的技能', market: '官方市场', repository: '外部市场' }
const emptyFilters = { keyword: '', scope: '', source: '' }
type Filters = typeof emptyFilters

function InstallationFilters({ apply }: { apply: (filters: Filters) => void }) {
  return <MarketAdminSearch label="用户安装技能查询" locked={false} apply={fields => apply({
    keyword: String(fields.get('keyword') ?? '').trim(),
    scope: String(fields.get('scope') ?? ''),
    source: String(fields.get('source') ?? ''),
  })} reset={() => apply({ ...emptyFilters })}>
    <label>关键词<span className="search-field">
      <Search size={16} aria-hidden="true" />
      <input name="keyword" type="search" maxLength={120} placeholder="搜索用户、技能代号、名称或项目" />
    </span></label>
    <label>安装位置<select name="scope" defaultValue="">
      <option value="">全部位置</option><option value="user">个人</option><option value="project">项目</option>
    </select></label>
    <label>安装来源<select name="source" defaultValue="">
      <option value="">全部来源</option>
      {Object.entries(sources).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
  </MarketAdminSearch>
}

function InstallationDetails({ item, close }: { item: AdminSkillInstallation; close: () => void }) {
  return <Modal title="安装详情" close={close} className="admin-drawer market-source-drawer">
    <div className="market-admin-form">
      <dl className="market-admin-source-details">
        <div><dt>用户</dt><dd>{item.owner.displayName || '—'}</dd></div>
        <div><dt>用户名</dt><dd>{item.owner.username}</dd></div>
        <div><dt>技能代号</dt><dd><code>{item.skillCode}</code></dd></div>
        <div><dt>技能名称</dt><dd>{item.name}</dd></div>
        <div><dt>安装位置</dt><dd>{item.project ? '项目' : '个人'}</dd></div>
        <div><dt>安装版本</dt><dd>v{item.version}</dd></div>
        {item.project && <>
          <div><dt>项目名称</dt><dd>{item.project.name}</dd></div>
          <div><dt>项目 ID</dt><dd>{item.project.id}</dd></div>
        </>}
        <div><dt>安装来源</dt><dd>{sources[item.source]}</dd></div>
        {item.sourceName && <div><dt>来源名称</dt><dd>{item.sourceName}</dd></div>}
        <div><dt>安装时间</dt><dd><time dateTime={item.installedAt}>{syncTime(item.installedAt)}</time></dd></div>
      </dl>
    </div>
  </Modal>
}

function InstallationRow({ item }: { item: AdminSkillInstallation }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return <tr>
    <th scope="row">{item.owner.displayName || item.owner.username}
      {item.owner.displayName && item.owner.displayName !== item.owner.username && <p className="admin-market-code">{item.owner.username}</p>}
    </th>
    <td>
      <button type="button" className="admin-market-title text-button" aria-haspopup="dialog" ref={button}
        onClick={() => setOpen(true)}><code>{item.skillCode}</code></button>
      <p className="admin-market-code">v{item.version}</p>
      {open && <InstallationDetails item={item} close={() => {
        setOpen(false)
        requestAnimationFrame(() => button.current?.focus({ preventScroll: true }))
      }} />}
    </td>
    <td>{item.name}</td>
    <td>{item.project ? <>项目<p className="admin-market-code">{item.project.name}</p></> : '个人'}</td>
    <td>{sources[item.source]}{item.sourceName && <p className="admin-market-code">{item.sourceName}</p>}</td>
    <td><time dateTime={item.installedAt}>{syncTime(item.installedAt)}</time></td>
  </tr>
}

export function AdminSkillInstallations({ header }: { header: ReactNode }) {
  const [query, setQuery] = useState({ filters: emptyFilters, page: 1, pageSize: 10 })
  const table = useRef<HTMLDivElement>(null)
  const load = useCallback((signal: AbortSignal) => {
    const params = new URLSearchParams({ page: String(query.page), pageSize: String(query.pageSize) })
    for (const [key, value] of Object.entries(query.filters)) if (value) params.set(key, value)
    return request(skillInstallationsPath + '?' + params, adminSkillInstallationsSchema, { signal, cache: 'no-store' })
  }, [query])
  const { data, error, loading, reload } = useProjectRequest(load, '无法加载用户安装技能。')
  const page = data ? Math.min(query.page, Math.max(1, Math.ceil(data.total / query.pageSize))) : query.page
  useEffect(() => {
    if (page !== query.page) setQuery(previous => ({ ...previous, page }))
  }, [page, query.page])
  useLayoutEffect(() => {
    if (table.current) table.current.scrollTop = 0
  }, [query])

  return <section className="admin-market-workspace admin-market-table-workspace">
    {header}
    <div className="admin-market-directory">
      <InstallationFilters apply={filters => setQuery(previous => ({ ...previous, filters, page: 1 }))} />
      <div className="admin-market-table-scroll" ref={table} role="region" aria-label="技能安装记录" tabIndex={0} aria-busy={loading}>
        <table className="admin-market-table admin-installations-table" aria-label="用户安装技能">
          <thead><tr>
            <th scope="col">用户</th><th scope="col">技能代号</th><th scope="col">技能名称</th>
            <th scope="col">安装位置</th><th scope="col">安装来源</th><th scope="col">安装时间</th>
          </tr></thead>
          <tbody>
            {data?.items.map(item => <InstallationRow key={item.id} item={item} />)}
            {!data?.items.length && <tr><td colSpan={6} className="admin-market-table-message">
              {loading ? <span role="status">正在加载安装记录…</span> : error ? <span role="alert">{error}{' '}
                <button type="button" className="text-button" onClick={reload}>重试</button></span> : '暂无符合条件的安装记录'}
            </td></tr>}
          </tbody>
        </table>
      </div>
      <MarketAdminPagination label="用户安装技能分页" total={data?.total} page={page} pageSize={query.pageSize} filters={query.filters}
        disabled={loading || !data} selectPage={next => setQuery(previous => ({ ...previous, page: next }))}
        selectPageSize={pageSize => setQuery(previous => ({ ...previous, pageSize, page: 1 }))} />
    </div>
  </section>
}
