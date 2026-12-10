import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { adminProjectStatusSchema, type AdminProject } from '@agent-server/protocol'
import { Folder, Search } from 'lucide-react'
import { Modal } from '../../app/Modal'
import { InternalLink, type Navigate } from '../../app/navigation'
import { MarketAdminPagination, MarketAdminSearch } from '../plugins/MarketAdminDirectory'
import { useProjectRequest } from '../projects/queries'
import { adminProjectsApi, type AdminProjectFilters } from './admin-projects-api'
import './admin-projects.css'

const defaultFilters: AdminProjectFilters = { keyword: '', status: 'active' }
const timestamp = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false })
export const adminProjectsPath = '/admin/projects'

function ProjectTime({ value }: { value: string | null }) {
  return value ? <time dateTime={value}>{timestamp.format(new Date(value))}</time> : '—'
}

function ProjectOwner({ owner }: { owner: AdminProject['owner'] }) {
  return owner ? <>{owner.displayName}<small className="admin-project-owner-account">{owner.username}</small></> : '—'
}

function ProjectStatus({ removedAt }: { removedAt: AdminProject['removedAt'] }) {
  return <span className={'admin-market-status' + (removedAt ? '' : ' admin-market-status-active')}>
    {removedAt ? '已移除' : '未移除'}
  </span>
}

function ProjectFilters({ filters, apply }: { filters: AdminProjectFilters; apply: (next: AdminProjectFilters) => void }) {
  const [draft, setDraft] = useState(filters)
  return <MarketAdminSearch label="搜索项目" locked={false} apply={() => apply({ ...draft, keyword: draft.keyword.trim() })} reset={() => {
    setDraft(defaultFilters)
    apply(defaultFilters)
  }}>
    <label>关键词<span className="search-field">
      <Search size={16} aria-hidden="true" />
      <input type="search" name="keyword" maxLength={120} value={draft.keyword} placeholder="搜索项目名称或所有者"
        onChange={event => setDraft({ ...draft, keyword: event.target.value })} />
    </span></label>
    <label>项目状态<select name="status" value={draft.status} onChange={event => {
      const status = adminProjectStatusSchema.safeParse(event.target.value)
      if (status.success) setDraft({ ...draft, status: status.data })
    }}>
      <option value="active">未移除</option>
      <option value="removed">已移除</option>
      <option value="all">全部状态</option>
    </select></label>
  </MarketAdminSearch>
}

function ProjectDetailDrawer({ id, close }: { id: string; close: () => void }) {
  const load = useCallback((signal: AbortSignal) => adminProjectsApi.detail(id, signal), [id])
  const { data, error, loading, reload } = useProjectRequest(load, '无法读取项目详情。')
  return <Modal title="项目详情" close={close} className="admin-drawer">
    <section className="admin-project-detail" aria-busy={loading} aria-label="项目基本信息">
      {data ? <>
        <header>
          <Folder size={20} aria-hidden="true" /><h3>{data.name}</h3><ProjectStatus removedAt={data.removedAt} />
        </header>
        <dl>
          <div><dt>项目 ID</dt><dd><code>{data.id}</code></dd></div>
          <div><dt>所有者</dt><dd><ProjectOwner owner={data.owner} /></dd></div>
          <div><dt>创建时间</dt><dd><ProjectTime value={data.createdAt} /></dd></div>
          {data.removedAt && <div><dt>移除时间</dt><dd><ProjectTime value={data.removedAt} /></dd></div>}
        </dl>
      </> : <p className="admin-project-detail-message">
        {loading ? <span role="status">正在加载项目详情…</span> : <span role="alert">{error}{' '}
          <button type="button" className="text-button" onClick={reload}>重试</button></span>}
      </p>}
    </section>
  </Modal>
}

export function AdminProjectsWorkspace({ header, projectId, openDetail, closeDetail }: {
  header: ReactNode; projectId?: string; openDetail: Navigate; closeDetail: () => void
}) {
  const [query, setQuery] = useState({ filters: defaultFilters, page: 1, pageSize: 10 })
  const table = useRef<HTMLDivElement>(null)
  const previousProjectId = useRef(projectId)
  const load = useCallback((signal: AbortSignal) => adminProjectsApi.list(query.filters, query.page, query.pageSize, signal), [query])
  const { data, error, loading, reload } = useProjectRequest(load, '无法加载项目列表。')
  const page = data ? Math.min(query.page, Math.max(1, Math.ceil(data.total / query.pageSize))) : query.page

  useEffect(() => {
    if (!loading && page !== query.page) setQuery(previous => ({ ...previous, page }))
  }, [loading, page, query.page])
  useLayoutEffect(() => {
    if (table.current) table.current.scrollTop = 0
  }, [query])
  useEffect(() => {
    const previous = previousProjectId.current
    previousProjectId.current = projectId
    if (projectId || !previous) return
    const link = table.current?.querySelector<HTMLAnchorElement>(`a[href="${adminProjectsPath}/${previous}"]`)
    const focusTarget = link ?? table.current
    focusTarget?.focus({ preventScroll: true })
  }, [projectId])

  return <section className="admin-market-workspace admin-market-table-workspace admin-projects-workspace">
    {header}
    <div className="admin-market-directory">
      <ProjectFilters filters={query.filters} apply={filters => setQuery(previous => ({ ...previous, filters, page: 1 }))} />
      <div className="admin-market-table-scroll" ref={table} role="region" aria-label="项目列表" tabIndex={0} aria-busy={loading}>
        <table className="admin-market-table admin-project-table" aria-label="项目记录">
          <thead><tr>
            <th scope="col" className="admin-project-id-column">项目 ID</th>
            <th scope="col" className="admin-project-name-column">项目名称</th>
            <th scope="col">所有者</th><th scope="col" className="admin-project-date-column">创建时间</th><th scope="col">状态</th>
          </tr></thead>
          <tbody>{data?.items.map(project => <tr key={project.id}>
            <td className="admin-project-id-column"><code>{project.id}</code></td>
            <th scope="row">
              <InternalLink href={adminProjectsPath + '/' + project.id} navigate={openDetail} className="admin-market-title text-button" aria-haspopup="dialog">
                <Folder size={16} aria-hidden="true" />{project.name}
              </InternalLink>
            </th>
            <td><ProjectOwner owner={project.owner} /></td>
            <td className="admin-project-date-column"><ProjectTime value={project.createdAt} /></td>
            <td><ProjectStatus removedAt={project.removedAt} /></td>
          </tr>)}
            {!data?.items.length && <tr><td colSpan={5} className="admin-market-table-message">
              {loading ? <span role="status">正在加载项目…</span> : error ? <span role="alert">{error}{' '}
                <button type="button" className="text-button" onClick={reload}>重试</button></span> : '暂无符合条件的项目'}
            </td></tr>}
          </tbody>
        </table>
      </div>
      <MarketAdminPagination label="项目列表分页" total={data?.total} page={page} pageSize={query.pageSize} filters={query.filters}
        disabled={loading || !data} selectPage={next => setQuery(previous => ({ ...previous, page: next }))}
        selectPageSize={pageSize => setQuery(previous => ({ ...previous, pageSize, page: 1 }))} />
    </div>
    {projectId && <ProjectDetailDrawer id={projectId} close={closeDetail} />}
  </section>
}
