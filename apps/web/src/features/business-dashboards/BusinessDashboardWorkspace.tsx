import { useEffect, useLayoutEffect, useRef, useState, type Ref, type RefObject } from 'react'
import { ArrowLeft, ArrowUpRight, ChartColumnIncreasing, ChevronRight, ExternalLink, FolderOpen, PanelLeftOpen, Plus } from 'lucide-react'
import { businessDashboardDirectorySchema, businessDashboardFolderSchema, businessDashboardPinSchema, dashboardIdSchema,
  type BusinessDashboardDirectory, type BusinessDashboardFolder } from '@agent-server/protocol'
import { ApiError, currentSessionRevision, errorText, request, write } from '../../api/client'
import { InternalLink, type Navigate } from '../../app/navigation'
import { DashboardEditor, type DashboardEdit } from './DashboardEditor'
import { DashboardSidebar } from './DashboardSidebar'
import { businessDashboardUrl } from './routes'
import './business-dashboards.css'

const resolvedReportSchema = businessDashboardFolderSchema.pick({ id: true })

export function BusinessDashboardWorkspace({ route, reportId, navigate, replaceRoute, backAfterDelete, sidebarOpen, expand, collapse, menuRef, reopenRef }: {
  route: string
  reportId?: string
  navigate: Navigate
  replaceRoute: (current: string, canonical: string) => void
  backAfterDelete: () => void
  sidebarOpen: boolean
  expand: () => void
  collapse: () => void
  menuRef: RefObject<HTMLElement | null>
  reopenRef: Ref<HTMLButtonElement>
}) {
  const [directory, setDirectory] = useState<BusinessDashboardDirectory>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [linkFailure, setLinkFailure] = useState<{ route: string; message?: string }>()
  const [edit, setEdit] = useState<DashboardEdit>()
  const [pinError, setPinError] = useState('')
  const [pendingPins, setPendingPins] = useState<ReadonlySet<string>>(() => new Set())
  const directoryRequest = useRef<AbortController>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const sidebarEditorOpener = useRef<HTMLElement>(null)
  const folder = reportId ? directory?.folders.find(folder => folder.reports.some(report => report.id === reportId)) : undefined
  const report = folder?.reports.find(item => item.id === reportId)
  const legacyReportId = reportId && !dashboardIdSchema.safeParse(reportId).success ? reportId : undefined
  const linkResolved = linkFailure?.route === route
  const loadError = error || (linkResolved ? linkFailure?.message : undefined)
  const reportUrl = report && new URL(report.embedUrl).origin !== window.location.origin ? report.embedUrl : undefined
  const headingText = report?.name ?? '业务看板'
  const canOpenEditor = directory?.canManage || (edit?.type === 'report' && !edit.report)

  useEffect(() => {
    const controller = new AbortController()
    directoryRequest.current = controller
    const { signal } = controller
    void request(businessDashboardUrl(), businessDashboardDirectorySchema, { signal }).then(
      data => { if (!signal.aborted) setDirectory(data) },
      failure => {
        if (signal.aborted) return
        if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403 || failure.code === 'AUTH_CONTEXT_CHANGED')) {
          setDirectory(undefined)
        }
        setError(errorText(failure, '业务看板目录加载失败。'))
      },
    )
    return () => controller.abort()
  }, [attempt])

  useEffect(() => {
    if (!legacyReportId) return
    const controller = new AbortController()
    const { signal } = controller
    void request(businessDashboardUrl() + '/reports/' + encodeURIComponent(legacyReportId), resolvedReportSchema, { signal }).then(
      ({ id }) => {
        if (signal.aborted) return
        const queryStart = route.indexOf('?')
        replaceRoute(route, businessDashboardUrl(id) + (queryStart < 0 ? '' : route.slice(queryStart)))
      },
      failure => {
        if (signal.aborted) return
        const missing = failure instanceof ApiError && failure.status === 404
        setLinkFailure({ route, ...(missing ? {} : { message: errorText(failure, '看板链接加载失败。') }) })
      },
    )
    return () => controller.abort()
  }, [attempt, legacyReportId, replaceRoute, route])

  useEffect(() => {
    sidebarEditorOpener.current = null
    setEdit(undefined)
  }, [reportId])
  useEffect(() => {
    if (!menuRef.current?.contains(document.activeElement)) heading.current?.focus({ preventScroll: true })
  }, [reportId, headingText, menuRef])
  useLayoutEffect(() => {
    const focusTarget = sidebarEditorOpener.current
    if (edit || !focusTarget) return
    sidebarEditorOpener.current = null
    const target = focusTarget.isConnected ? focusTarget : menuRef.current
    target?.focus({ preventScroll: true })
  }, [edit, menuRef])

  function reload() {
    directoryRequest.current?.abort()
    setError('')
    setLinkFailure(undefined)
    setAttempt(value => value + 1)
  }

  async function changePin(id: string, pinned: boolean) {
    if (pendingPins.has(id)) return
    const revision = currentSessionRevision()
    setPendingPins(current => new Set([...current, id]))
    setPinError('')
    try {
      const result = await request(businessDashboardUrl() + '/reports/' + encodeURIComponent(id) + '/pin',
        businessDashboardPinSchema, write({ pinned }, 'PUT'))
      if (currentSessionRevision() !== revision) return
      setDirectory(current => {
        if (!current) return current
        const remaining = current.pinnedReportIds.filter(reportId => reportId !== result.id)
        return { ...current, pinnedReportIds: result.pinned ? [result.id, ...remaining] : remaining }
      })
      reload()
    } catch (failure) {
      if (currentSessionRevision() === revision) setPinError(errorText(failure, '置顶状态保存失败，请重试。'))
    } finally {
      setPendingPins(current => new Set([...current].filter(value => value !== id)))
    }
  }

  function openSidebarEditor(action: DashboardEdit, trigger: HTMLButtonElement) {
    sidebarEditorOpener.current = trigger.closest('.sidebar-row')?.querySelector<HTMLElement>('.sidebar-row-link') ?? trigger
    setEdit(action)
  }

  function closeEditor(focusTarget = sidebarEditorOpener.current) {
    sidebarEditorOpener.current = focusTarget
    setEdit(undefined)
  }

  function editorSaved(savedFolder?: BusinessDashboardFolder) {
    if (edit?.type === 'folder' && edit.continueToReport && savedFolder) {
      setDirectory(current => current && !current.folders.some(folder => folder.id === savedFolder.id)
        ? { ...current, folders: [...current.folders, { ...savedFolder, reports: [] }] } : current)
      setEdit({ type: 'report', folderId: savedFolder.id })
    } else if (edit?.type === 'delete') {
      const removedCurrentReport = edit.resource === 'reports' && edit.id === reportId
      closeEditor(sidebarEditorOpener.current && !removedCurrentReport ? menuRef.current : null)
      if (removedCurrentReport) backAfterDelete()
    } else {
      closeEditor()
    }
    reload()
  }

  const expandMenu = !sidebarOpen && <button className="icon-button dashboard-expand" type="button" aria-label="展开二级菜单"
    title="展开二级菜单" aria-expanded="false" onClick={expand} ref={reopenRef}><PanelLeftOpen size={19} aria-hidden="true" /></button>

  return <>
    <DashboardSidebar folders={directory?.folders} folderId={folder?.id} reportId={reportId}
      menuRef={menuRef} collapse={collapse} error={error} reload={reload}
      pins={{ ids: directory?.pinnedReportIds, pending: pendingPins, error: pinError, change: changePin }}
      canManage={directory?.canManage === true} edit={directory ? openSidebarEditor : undefined} navigate={path => {
        navigate(path)
        requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }))
      }} />
    {sidebarOpen && <button className="mobile-backdrop" type="button" aria-label="关闭二级菜单" onClick={collapse} />}
    <main className={'workspace-main ' + (reportId ? 'dashboard-view' : 'dashboard-directory')}>
      {reportId ? <header className="dashboard-view-header">
        <div className="dashboard-view-title">
          {expandMenu}
          <InternalLink navigate={navigate} href={businessDashboardUrl()} className="dashboard-back">
            <ArrowLeft size={16} aria-hidden="true" />业务看板
          </InternalLink>
          {folder && <span className="dashboard-folder-path"><ChevronRight size={14} aria-hidden="true" />{folder.name}</span>}
          <h1 tabIndex={-1} ref={heading}>{report?.name ?? '看板详情'}</h1>
        </div>
        {report && <div className="dashboard-view-actions">
          {directory?.canManage && <>
            <button type="button" className="dashboard-button" onClick={() => setEdit({ type: 'report', folderId: report.folderId, report })}>编辑看板</button>
            <button type="button" className="dashboard-button" onClick={() => setEdit({
              type: 'delete', resource: 'reports', id: report.id, name: report.name,
            })}>删除看板</button>
          </>}
          {reportUrl && <a href={reportUrl} target="_blank" rel="noopener noreferrer" className="dashboard-button dashboard-external">
            <ExternalLink size={15} aria-hidden="true" />在新标签页打开
          </a>}
        </div>}
      </header> : <header className="dashboard-directory-header">
        <div className="dashboard-directory-title">{expandMenu}<h1 tabIndex={-1} ref={heading}>业务看板</h1></div>
        {directory?.canManage && <button type="button" className="solid-button dashboard-create" onClick={() => setEdit({ type: 'folder' })}>
          <Plus size={16} aria-hidden="true" />新建目录
        </button>}
      </header>}

      {loadError && <div className="dashboard-state"><p role="alert">{loadError}</p>
        <button className="dashboard-button" type="button" onClick={reload}>重试</button>
      </div>}
      {!directory ? !error && <p className="dashboard-state" role="status">正在加载看板目录…</p>
        : reportId ? report && reportUrl ? <>
          <p className="dashboard-embed-help">若报表未显示或需要登录，请在新标签页打开。</p>
          <iframe key={report.id + reportUrl} className="dashboard-frame" src={reportUrl} title={report.name}
            sandbox="allow-scripts allow-same-origin allow-forms" referrerPolicy="no-referrer" />
        </> : <p className="dashboard-state" role="status">{report ? '看板嵌入地址不可用。'
          : legacyReportId && !linkResolved ? '正在打开看板…' : '找不到此看板。'}</p>
        : directory.folders.length ? <div className="dashboard-folders">
          {directory.folders.map(item => <section className="dashboard-folder" key={item.id} aria-labelledby={'dashboard-folder-' + item.id}>
            <div className="dashboard-folder-header">
              <h2 id={'dashboard-folder-' + item.id}><FolderOpen size={19} aria-hidden="true" />{item.name}</h2>
              <div className="dashboard-folder-actions">
                {directory.canManage && <>
                  <button type="button" className="dashboard-button" onClick={() => setEdit({ type: 'folder', folder: item })}>编辑目录</button>
                  {item.reports.length === 0 && <button type="button" className="dashboard-button" onClick={() => setEdit({
                    type: 'delete', resource: 'folders', id: item.id, name: item.name,
                  })}>删除目录</button>}
                </>}
                <button type="button" className="dashboard-button dashboard-add" onClick={() => setEdit({ type: 'report', folderId: item.id })}>
                  <Plus size={15} aria-hidden="true" />添加看板
                </button>
              </div>
            </div>
            {item.reports.length ? <ul className="dashboard-reports">
              {item.reports.map(result => <li key={result.id}>
                <InternalLink className="dashboard-report-link" href={businessDashboardUrl(result.id)} navigate={navigate}>
                  <span className="dashboard-report-icon"><ChartColumnIncreasing size={19} aria-hidden="true" /></span>
                  <span>{result.name}</span><ArrowUpRight className="dashboard-report-arrow" size={16} aria-hidden="true" />
                </InternalLink>
              </li>)}
            </ul> : <p className="dashboard-empty-folder">此目录暂无看板</p>}
          </section>)}
        </div> : <div className="dashboard-empty">
          <FolderOpen size={31} aria-hidden="true" />
          <h2>暂无看板目录</h2>
          <p>{directory.canManage ? '新建目录后即可添加外部报表。' : '新建看板时会自动创建默认目录。'}</p>
        </div>}

      {directory && canOpenEditor && edit && <DashboardEditor key={edit.type} edit={edit} folders={directory.folders}
        close={() => closeEditor()} saved={editorSaved} />}
    </main>
  </>
}
