import { useEffect, useId, useRef, useState, type Ref } from 'react'
import { ChartColumnIncreasing, ChevronDown, Folder, LayoutList, PanelLeftClose, PencilLine, Pin, PinOff, Plus, Trash2 } from 'lucide-react'
import type { BusinessDashboardDirectoryFolder, BusinessDashboardReport } from '@agent-server/protocol'
import { InternalLink, type Navigate } from '../../app/navigation'
import type { DashboardEdit } from './DashboardEditor'
import { businessDashboardUrl } from './routes'

type EditDashboard = (edit: DashboardEdit, trigger: HTMLButtonElement) => void
type ReportPins = {
  ids?: readonly string[]
  pending: ReadonlySet<string>
  error: string
  change: (id: string, pinned: boolean) => void
}

export function DashboardSidebar({ folders, folderId, reportId, error, reload, navigate, collapse, menuRef, canManage, edit, pins }: {
  folders?: BusinessDashboardDirectoryFolder[]
  folderId?: string
  reportId?: string
  error: string
  reload: () => void
  navigate: Navigate
  collapse: () => void
  menuRef: Ref<HTMLElement>
  canManage: boolean
  edit?: EditDashboard
  pins: ReportPins
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const pinnedToggle = useRef<HTMLButtonElement>(null)
  const pinnedId = useId()
  const allId = useId()
  const reportsById = new Map(folders?.flatMap(folder => folder.reports.map(report => [report.id, report] as const)))
  const pinnedReports = (pins.ids ?? []).flatMap(id => {
    const report = reportsById.get(id)
    return report ? [report] : []
  })

  useEffect(() => {
    if (folderId) {
      setCollapsed(current => current.has(folderId) ? new Set([...current].filter(id => id !== folderId)) : current)
    }
  }, [folderId, reportId])

  function toggle(folderId: string) {
    setCollapsed(current => current.has(folderId)
      ? new Set([...current].filter(id => id !== folderId))
      : new Set([...current, folderId]))
  }

  function editInSidebar(action: DashboardEdit, trigger: HTMLButtonElement) {
    if (action.type === 'report' && !action.report && action.folderId) {
      setCollapsed(current => new Set([...current].filter(id => id !== action.folderId)))
    }
    edit?.(action, trigger)
  }

  function newReport(trigger: HTMLButtonElement) {
    const targetFolder = folderId ?? folders?.[0]?.id
    editInSidebar(canManage && !targetFolder
      ? { type: 'folder', continueToReport: true }
      : { type: 'report', folderId: targetFolder }, trigger)
  }

  function changePin(id: string, pinned: boolean) {
    if (pinned) setPinnedOpen(true)
    pins.change(id, pinned)
  }

  const reportPins = { ...pins, change: changePin }

  return <aside className="sidebar home-sidebar dashboard-sidebar" aria-label="业务看板菜单">
    <header className="sidebar-header">
      <h2>业务看板</h2>
      <div className="sidebar-actions">
        <button className="icon-button" type="button" title="收起二级菜单" aria-label="收起二级菜单" aria-expanded="true"
          onClick={collapse}><PanelLeftClose size={18} aria-hidden="true" /></button>
      </div>
    </header>
    <nav className="sidebar-scroll" aria-label="业务看板导航" ref={menuRef} tabIndex={-1}>
      <button className="sidebar-item new-link dashboard-new-report" type="button" aria-haspopup="dialog" disabled={!edit}
        onClick={event => newReport(event.currentTarget)}>
        <PencilLine size={17} aria-hidden="true" />新建看板
      </button>
      <section className="sidebar-section sidebar-chat-group" aria-labelledby={pinnedId + '-label'}>
        <button id={pinnedId + '-label'} ref={pinnedToggle} type="button" className="sidebar-item"
          aria-expanded={pinnedOpen} aria-controls={pinnedId} onClick={() => setPinnedOpen(open => !open)}>
          <Pin size={17} aria-hidden="true" />置顶看板
        </button>
        {pins.error && <p className="sidebar-empty" role="alert">{pins.error}</p>}
        <div className="dashboard-sidebar-reports" id={pinnedId} hidden={!pinnedOpen}>
          {pinnedReports.map(report => <DashboardReportRow key={report.id} report={report}
            active={report.id === reportId} navigate={navigate} edit={canManage ? edit : undefined} pins={reportPins}
            focusOnUnpin={() => pinnedToggle.current?.focus({ preventScroll: true })} />)}
          {folders && pinnedReports.length === 0 && <p className="sidebar-empty">暂无置顶看板</p>}
        </div>
      </section>
      <section className="sidebar-section" aria-labelledby={allId}>
        <div className={'sidebar-row' + (!reportId ? ' selected' : '')}>
          <InternalLink id={allId} className="sidebar-row-link" href={businessDashboardUrl()} navigate={navigate}
            aria-current={!reportId ? 'page' : undefined}><LayoutList size={17} aria-hidden="true" />全部看板</InternalLink>
          {canManage && edit && <button type="button" className="icon-button sidebar-create-action" title="新建目录" aria-label="新建目录"
            aria-haspopup="dialog" onClick={event => edit({ type: 'folder' }, event.currentTarget)}><Plus size={17} aria-hidden="true" /></button>}
        </div>
        {error && <p className="sidebar-empty">看板目录加载失败 <button type="button" className="text-button" onClick={reload}>重试</button></p>}
        {!folders ? !error && <p className="sidebar-empty">正在加载看板目录…</p>
          : folders.length === 0 ? <p className="sidebar-empty">暂无看板目录</p>
          : folders.map(folder => <DashboardFolder key={folder.id} folder={folder} reportId={reportId} navigate={navigate}
            expanded={!collapsed.has(folder.id)} toggle={() => toggle(folder.id)}
            canManage={canManage} edit={edit && editInSidebar} pins={reportPins} />)}
      </section>
    </nav>
  </aside>
}

function DashboardFolder({ folder, reportId, expanded, toggle, navigate, canManage, edit, pins }: {
  folder: BusinessDashboardDirectoryFolder
  reportId?: string
  expanded: boolean
  toggle: () => void
  navigate: Navigate
  canManage: boolean
  edit?: EditDashboard
  pins: ReportPins
}) {
  const listId = 'dashboard-menu-folder-' + folder.id
  const hasReports = folder.reports.length > 0
  return <section aria-labelledby={listId + '-label'}>
    <div className="sidebar-row dashboard-sidebar-folder">
      <button id={listId + '-label'} type="button" className="sidebar-row-link"
        aria-expanded={expanded} aria-controls={listId} title={folder.name} onClick={toggle}>
        <ChevronDown size={14} aria-hidden="true" /><Folder size={16} aria-hidden="true" /><span>{folder.name}</span>
      </button>
      {edit && <div className="row-actions">
        <button type="button" className="icon-button" title="添加看板" aria-label={`在${folder.name}中添加看板`}
          aria-haspopup="dialog" onClick={event => edit({ type: 'report', folderId: folder.id }, event.currentTarget)}>
          <Plus size={16} aria-hidden="true" />
        </button>
        {canManage && <>
          <button type="button" className="icon-button" title="编辑目录" aria-label={`编辑目录 ${folder.name}`}
            aria-haspopup="dialog" onClick={event => edit({ type: 'folder', folder }, event.currentTarget)}>
            <PencilLine size={15} aria-hidden="true" />
          </button>
          <button type="button" className="icon-button" title={hasReports ? '请先移走或删除目录中的看板' : '删除目录'}
            aria-label={`删除目录 ${folder.name}`} aria-haspopup="dialog" disabled={hasReports}
            onClick={event => edit({ type: 'delete', resource: 'folders', id: folder.id, name: folder.name }, event.currentTarget)}>
            <Trash2 size={15} aria-hidden="true" />
          </button>
        </>}
      </div>}
    </div>
    <div className="dashboard-sidebar-reports" id={listId} hidden={!expanded}>
      {hasReports ? folder.reports.map(report =>
        <DashboardReportRow key={report.id} report={report} active={report.id === reportId} navigate={navigate}
          edit={canManage ? edit : undefined} pins={pins} />)
        : <p className="sidebar-empty">暂无看板</p>}
    </div>
  </section>
}

function DashboardReportRow({ report, active, navigate, edit, pins, focusOnUnpin }: {
  report: BusinessDashboardReport
  active: boolean
  navigate: Navigate
  edit?: EditDashboard
  pins: ReportPins
  focusOnUnpin?: () => void
}) {
  const pinned = pins.ids?.includes(report.id) === true
  const pinLabel = pinned ? '取消置顶' : '置顶看板'
  return <div className={'sidebar-row' + (active ? ' selected' : '')}>
    <InternalLink className="sidebar-row-link" href={businessDashboardUrl(report.id)} navigate={navigate}
      aria-current={active ? 'page' : undefined} title={report.name}>
      <ChartColumnIncreasing size={16} aria-hidden="true" /><span>{report.name}</span>
    </InternalLink>
    <div className="row-actions">
      <button type="button" className="icon-button" title={pinLabel} aria-label={`${pinLabel} ${report.name}`}
        disabled={pins.pending.has(report.id)} onClick={event => {
          if (pinned && event.detail === 0) focusOnUnpin?.()
          pins.change(report.id, !pinned)
        }}>{pinned ? <PinOff size={15} aria-hidden="true" /> : <Pin size={15} aria-hidden="true" />}</button>
      {edit && <>
        <button type="button" className="icon-button" title="编辑看板" aria-label={`编辑看板 ${report.name}`}
          aria-haspopup="dialog" onClick={event => edit({ type: 'report', folderId: report.folderId, report }, event.currentTarget)}>
          <PencilLine size={15} aria-hidden="true" />
        </button>
        <button type="button" className="icon-button" title="删除看板" aria-label={`删除看板 ${report.name}`}
          aria-haspopup="dialog" onClick={event => edit({ type: 'delete', resource: 'reports', id: report.id, name: report.name }, event.currentTarget)}>
          <Trash2 size={15} aria-hidden="true" />
        </button>
      </>}
    </div>
  </div>
}
