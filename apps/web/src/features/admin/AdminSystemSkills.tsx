import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Plus, Search } from 'lucide-react'
import {
  adminSystemSkillPageSchema, marketSourcesSchema, repositorySkillSourcesSchema,
  type AdminSystemSkill, type SystemSkillCandidate, type SystemSkillPin,
} from '@agent-server/protocol'
import { ApiError, request } from '../../api/client'
import { Modal } from '../../app/Modal'
import { Select } from '../../app/Select'
import type { Navigate } from '../../app/navigation'
import { ManagedPackageSources } from '../plugins/ManagedMarketSkill'
import { MarketAdminPagination, MarketAdminSearch } from '../plugins/MarketAdminDirectory'
import { decodeManagedSkillSources } from '../plugins/managed-skill-sources'
import { syncTime } from '../plugins/market-sync-format'
import { useProjectRequest } from '../projects/queries'
import { SystemSkillActions, useSystemSkillChanges } from './SystemSkillActions'
import { systemInstallPath, systemSkillsPath, systemVersionLabel } from './system-skills'
import './admin-system-skills.css'

type Filters = { keyword: string; sourceCode: string; status: string }
const defaults = (installing: boolean): Filters => ({ keyword: '', sourceCode: '', status: installing ? 'available' : 'all' })

function loadSources(signal: AbortSignal) {
  return request('/admin/skills/sources?kind=skill', marketSourcesSchema, { signal })
}

function SystemFilters({ installing, title, apply }: {
  installing: boolean; title: string; apply: (filters: Filters) => void
}) {
  const sources = useProjectRequest(loadSources, '无法读取市场来源。')
  return <>
    <MarketAdminSearch label={title + '查询'} locked={false} apply={fields => apply({
      keyword: String(fields.get('keyword') ?? '').trim(), sourceCode: String(fields.get('sourceCode') ?? ''),
      status: String(fields.get('status') ?? 'all'),
    })} reset={() => apply(defaults(installing))}>
      <label>关键词<span className="search-field">
        <Search size={16} aria-hidden="true" />
        <input type="search" name="keyword" maxLength={120} placeholder="搜索技能代号或名称" />
      </span></label>
      <label>来源<Select name="sourceCode" defaultValue="">
        <option value="">全部来源</option>
        {sources.data?.sources.filter(source => !installing || source.enabled).map(source =>
          <option value={source.sourceCode} key={source.sourceCode}>{source.name}{source.enabled ? '' : '（已停用）'}</option>)}
      </Select></label>
      {installing && <label>安装状态<Select name="status" defaultValue="available">
        <option value="all">全部状态</option>
        <option value="available">未安装</option>
        <option value="installed">已安装</option>
        <option value="upgrade">可升级</option>
      </Select></label>}
    </MarketAdminSearch>
    {sources.error && <p role="alert">{sources.error} <button className="text-button" onClick={sources.reload}>重试</button></p>}
  </>
}

function SystemSkillDetail({ skillCode, item, close }: {
  skillCode: string; item: SystemSkillCandidate | SystemSkillPin; close: () => void
}) {
  const pin = 'revision' in item ? item : undefined
  const load = useCallback(async (signal: AbortSignal) => {
    const query = new URLSearchParams('revision' in item ? { revision: item.revision } : { itemId: item.itemId, commit: item.commit })
    const files = await request(systemSkillsPath + '/files?' + query, repositorySkillSourcesSchema, { signal, cache: 'no-store' })
    if (files.commit !== item.commit) throw new ApiError(409, 'SKILL_INSTALLATION_CHANGED', '版本已变更，请刷新列表后重试。')
    return decodeManagedSkillSources(skillCode, files)
  }, [item, skillCode])
  const sources = useProjectRequest(load, '无法读取该版本的源文件。')
  return <Modal title={pin ? '系统安装详情' : '技能详情'} close={close} className="admin-drawer market-source-drawer system-skill-detail">
    <div className="market-admin-form">
      <dl className="market-admin-source-details">
        <div><dt>技能代号</dt><dd><code>{skillCode}</code></dd></div>
        <div><dt>技能名称</dt><dd>{item.title}</dd></div>
        <div><dt>来源</dt><dd>{item.sourceName}</dd></div>
        <div><dt>{pin ? '安装版本' : '市场版本'}</dt><dd>v{item.version}</dd></div>
        {pin && <>
          <div><dt>安装人</dt><dd>{pin.installedBy}</dd></div>
          <div><dt>安装时间</dt><dd><time dateTime={pin.installedAt}>{syncTime(pin.installedAt)}</time></dd></div>
        </>}
        <div className="market-admin-wide"><dt>简介</dt><dd>{item.summary}</dd></div>
        <div className="market-admin-wide"><dt>提交号</dt><dd><code>{item.commit}</code></dd></div>
      </dl>
    </div>
    <ManagedPackageSources sources={sources} kind="skill" label="正在读取技能源文件…" />
  </Modal>
}

function SystemSkillRow({ item, installing, disabled, review }: {
  item: AdminSystemSkill; installing: boolean; disabled: boolean; review: ReturnType<typeof useSystemSkillChanges>['review']
}) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const { skillCode, installed, candidate } = item
  const selected = installing ? candidate : installed
  if (!selected) return null
  return <tr>
    <td>
      <button type="button" className="admin-market-title text-button" aria-haspopup="dialog" ref={button}
        disabled={disabled} onClick={() => setOpen(true)}><code>{skillCode}</code></button>
      {open && <SystemSkillDetail skillCode={skillCode} item={selected} close={() => {
        setOpen(false)
        requestAnimationFrame(() => button.current?.focus({ preventScroll: true }))
      }} />}
    </td>
    <th scope="row">{selected.title}</th>
    <td>{selected.sourceName}</td>
    <td>v{selected.version}</td>
    {installing ? <td>{systemVersionLabel(item, selected.itemId)}</td> : installed && <>
      <td>{candidate ? 'v' + candidate.version : '—'}</td>
      <td>{installed.installedBy}</td>
      <td><time dateTime={installed.installedAt}>{syncTime(installed.installedAt)}</time></td>
    </>}
    <td><div className="market-admin-actions">
      <SystemSkillActions item={item} view={installing ? 'market' : 'installed'} review={review} disabled={disabled} />
    </div></td>
  </tr>
}

function useSystemDirectory(installing: boolean) {
  const [query, setQuery] = useState({ filters: defaults(installing), page: 1, pageSize: 10 })
  const table = useRef<HTMLDivElement>(null)
  const load = useCallback((signal: AbortSignal) => {
    const params = new URLSearchParams({ view: installing ? 'market' : 'installed',
      page: String(query.page), pageSize: String(query.pageSize) })
    for (const [key, value] of Object.entries(query.filters)) if (value) params.set(key, value)
    return request(systemSkillsPath + '?' + params, adminSystemSkillPageSchema, { signal, cache: 'no-store' })
  }, [query, installing])
  const result = useProjectRequest(load, '无法加载系统技能。')
  const page = result.data ? Math.min(query.page, Math.max(1, Math.ceil(result.data.total / query.pageSize))) : query.page
  useEffect(() => {
    if (page !== query.page) setQuery(previous => ({ ...previous, page }))
  }, [page, query.page])
  useLayoutEffect(() => {
    if (table.current) table.current.scrollTop = 0
  }, [query])
  return { ...result, table, query, setQuery, page }
}

export function AdminSystemSkills({ header, installing, navigate }: {
  header: ReactNode; installing: boolean; navigate: Navigate
}) {
  const title = installing ? '安装系统技能' : '系统安装技能'
  const { data, error, loading, reload, query, setQuery, page, table } = useSystemDirectory(installing)
  const [notice, setNotice] = useState('')
  const { review, dialog } = useSystemSkillChanges(reload, setNotice)
  return <section className="admin-market-workspace admin-market-table-workspace">
    {header}
    <div className="admin-market-directory system-skills">
      <SystemFilters installing={installing} title={title} apply={filters => {
        setNotice('')
        setQuery(previous => ({ ...previous, filters, page: 1 }))
      }} />
      <div className="admin-market-toolbar">
        {installing && <button type="button" className="market-admin-button" onClick={() => navigate(systemSkillsPath)}>
          <ArrowLeft size={16} aria-hidden="true" />返回系统安装技能
        </button>}
        {notice && <p role="status" className="market-admin-notice">{notice}</p>}
        {!installing && <button type="button" className="solid-button" onClick={() => navigate(systemInstallPath)}>
          <Plus size={16} aria-hidden="true" />安装系统技能
        </button>}
      </div>
      <div className="admin-market-table-scroll" ref={table} role="region" aria-label={title + '列表'} tabIndex={0} aria-busy={loading}>
        <table className="admin-market-table" aria-label={title}>
          <thead><tr>
            <th scope="col">技能代号</th><th scope="col">技能名称</th><th scope="col">来源</th>
            {installing ? <><th scope="col">市场版本</th><th scope="col">系统安装状态</th></> : <>
              <th scope="col">安装版本</th><th scope="col">最新版本</th><th scope="col">安装人</th><th scope="col">安装时间</th>
            </>}
            <th scope="col">操作</th>
          </tr></thead>
          <tbody>
            {data?.items.map(item => <SystemSkillRow key={installing ? item.candidate?.itemId : item.skillCode}
              item={item} installing={installing} disabled={loading} review={review} />)}
            {!data?.items.length && <tr><td colSpan={installing ? 6 : 8} className="admin-market-table-message">
              {loading ? <span role="status">正在加载技能…</span> : error ? <span role="alert">{error}{' '}
                <button type="button" className="text-button" onClick={reload}>重试</button></span>
                : installing ? '暂无符合条件的市场技能' : '暂无符合条件的系统安装技能'}
            </td></tr>}
          </tbody>
        </table>
      </div>
      <MarketAdminPagination label={title + '分页'} total={data?.total} page={page} pageSize={query.pageSize} filters={query.filters}
        disabled={loading || !data} selectPage={next => setQuery(previous => ({ ...previous, page: next }))}
        selectPageSize={pageSize => setQuery(previous => ({ ...previous, pageSize, page: 1 }))} />
      {dialog}
    </div>
  </section>
}
