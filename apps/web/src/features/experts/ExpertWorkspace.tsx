import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import {
  Archive, ArrowLeft, CirclePause, CirclePlay, Ellipsis, FolderPlus, PackageMinus,
  PanelLeftOpen, PencilLine, Plus, Search, Share2, Store, Trash2,
} from 'lucide-react'
import { idSchema, type Expert, type ExpertCapabilities, type ExpertFolder } from '@agent-server/protocol'
import { currentSessionRevision, errorText } from '../../api/client'
import { directoryGlyph, expertGlyph } from '../../app/directory-icons'
import { InternalLink, type Navigate } from '../../app/navigation'
import { expertApi } from './api'
import { ExpertDelistDialog, ExpertPublicationDialog, ExpertShareDialog } from './ExpertAccessDialogs'
import { ExpertDisableDialog, ExpertUninstallDialog } from './ExpertAvailabilityDialog'
import { ExpertBasicFields } from './ExpertBasicFields'
import { ExpertCard } from './ExpertCard'
import { ExpertDeleteDialog, type ExpertDeleteTarget } from './ExpertDeleteDialog'
import { ExpertDetailResources, ExpertDetailView, ExpertPinButton, ExpertStartChatButton } from './ExpertDetailView'
import { ExpertEditor } from './ExpertEditor'
import { ExpertFolderDialog } from './ExpertFolderDialog'
import { ExpertMarketWorkspace, type ExpertMarketFilters } from './ExpertMarket'
import { ExpertSidebar } from './ExpertSidebar'
import { defaultExpertFolder, expertFolderName, expertSourceLabels, expertUrl, isExpertRoute, readExpertRoute, type ExpertTab } from './model'
import { useExpertPublication, useExpertRequest } from './queries'
import './experts.css'

const loadDirectory = (_: null, signal: AbortSignal) => expertApi.list(signal)
const loadFolders = (_: null, signal: AbortSignal) => expertApi.folders(signal)
const loadCapabilities = (_: null, signal: AbortSignal) => expertApi.capabilities(signal)
const loadExpert = (id: string, signal: AbortSignal) => expertApi.detail(id, signal)
const activeUrl = () => window.location.pathname + window.location.search
type EditorSession = { route: string; expert?: Expert; folderId?: string | null }
type ManagementDialog = { route: string; expert: Expert; kind: 'share' | 'publication' | 'delist' | 'disable' | 'uninstall' }

export function ExpertWorkspace({ route, sidebarOpen, openSidebar, closeSidebar, navigate, replaceCurrentRoute, startChat, optionsChanged }: {
  route: string
  sidebarOpen: boolean
  openSidebar: () => void
  closeSidebar: () => void
  navigate: Navigate
  replaceCurrentRoute: (current: string, path: string) => void
  startChat: (id: string) => void
  optionsChanged: () => void
}) {
  const selection = readExpertRoute(route)
  const { id, folderId, pinned, market, tab } = selection
  const isLegacyFolder = folderId !== null && idSchema.safeParse(folderId).success
  const legacyFolder = useExpertRequest(isLegacyFolder,
    folderId ?? '', expertApi.folder, '业务分类加载失败。')
  const canonicalFolderId = legacyFolder.data?.id
  const assignedFolderId = folderId === defaultExpertFolder.id ? null : folderId
  const [search, setSearch] = useState('')
  const [marketFilters, setMarketFilters] = useState<ExpertMarketFilters>({ domainId: null, search: '' })
  const [editor, setEditorState] = useState<EditorSession>()
  const activeEditor = useRef<EditorSession>(undefined)
  const [folderEditor, setFolderEditor] = useState<{ route: string; folder?: ExpertFolder }>()
  const [deletion, setDeletion] = useState<{ route: string; target: ExpertDeleteTarget }>()
  const [management, setManagement] = useState<ManagementDialog>()
  const [pendingPins, setPendingPins] = useState<ReadonlySet<string>>(new Set())
  const [pinError, setPinError] = useState('')
  const [status, setStatus] = useState<{ id: string; saving: boolean; error?: string }>()
  const statusMutation = useRef(false)
  const pinMutations = useRef(new Set<string>())
  const main = useRef<HTMLElement>(null)
  const scrollArea = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLElement>(null)
  const reopen = useRef<HTMLButtonElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const visibleEditor = editor?.route === route ? editor : undefined
  const inlineEditor = tab === 'overview' && !!visibleEditor?.expert
  const visibleFolderEditor = folderEditor?.route === route ? folderEditor : undefined
  const visibleDeletion = deletion?.route === route ? deletion.target : undefined
  const visibleManagement = management?.route === route ? management : undefined
  const folders = useExpertRequest(true, null, loadFolders, '业务分类加载失败。')
  const savedFolders = folders.data ?? []
  const folderItems = [...savedFolders, defaultExpertFolder]
  const folder = folderItems.find(item => item.id === folderId)
  const directory = useExpertRequest(true, null, loadDirectory, '专家目录加载失败。')
  const detail = useExpertRequest(!market && !!id, !market && id ? id : '', loadExpert, '专家详情加载失败。')
  const current = detail.data
  const publication = useExpertPublication(current?.canManage ? current.id : undefined)
  const categoryHasBindings = !id && !!folder && !!directory.data?.some(expert =>
    expert.folderId === assignedFolderId && (expert.canManage || expert.builtin)
    && (expert.skillIds.length > 0 || expert.pluginIds.length > 0))
  const bindings = useExpertRequest(!!current?.canManage || !!visibleEditor || categoryHasBindings,
    null, loadCapabilities, '可绑定资源加载失败。')
  const sidebarSelection = current && !pinned && !folderId
    ? { ...selection, folderId: current.folderId ?? defaultExpertFolder.id } : selection
  const directoryExpert = directory.data?.find(expert => expert.id === id)
  const currentPinned = directoryExpert?.pinned ?? current?.pinned ?? false
  const currentStatus = current && status?.id === current.id ? status : undefined
  const query = search.trim().toLowerCase()
  const viewingAll = !folderId && !pinned && !market
  const showFolders = viewingAll && !query
  const results = directory.data?.filter(expert =>
    (pinned ? expert.pinned : viewingAll ? Boolean(query) : expert.folderId === assignedFolderId)
    && [expert.name, expert.code].some(value => value.toLowerCase().includes(query)))

  useEffect(() => {
    if (!folderId || !canonicalFolderId || folderId === canonicalFolderId) return
    const url = new URL(route, window.location.origin)
    url.searchParams.set('folder', canonicalFolderId)
    replaceCurrentRoute(route, url.pathname + url.search)
  }, [folderId, canonicalFolderId, route, replaceCurrentRoute])

  useEffect(() => {
    if (activeEditor.current && activeEditor.current.route !== route) {
      activeEditor.current = undefined
      setEditorState(undefined)
    }
    setManagement(undefined)
  }, [route])

  useLayoutEffect(() => {
    if (market && id && scrollArea.current) scrollArea.current.scrollTop = 0
  }, [market, id])

  function setEditor(session: EditorSession | undefined) {
    activeEditor.current = session
    setEditorState(session)
  }

  function expandMenu() {
    openSidebar()
    requestAnimationFrame(() => menu.current?.focus({ preventScroll: true }))
  }

  function collapseMenu() {
    closeSidebar()
    requestAnimationFrame(() => reopen.current?.focus())
  }

  function open(path: string) {
    const next = readExpertRoute(path)
    if (next.folderId !== folderId || next.pinned !== pinned || next.market !== market) setSearch('')
    setEditor(undefined)
    setFolderEditor(undefined)
    setDeletion(undefined)
    setManagement(undefined)
    setPinError('')
    navigate(path)
    requestAnimationFrame(() => main.current?.focus({ preventScroll: true }))
  }

  function closeEditor() {
    setEditor(undefined)
    if (inlineEditor) requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }))
  }

  function selectTab(path: string) {
    if (path !== route) setEditor(undefined)
    navigate(path)
  }

  function saved(expert: Expert) {
    optionsChanged()
    directory.reload()
    if (!visibleEditor) return
    const currentUrl = activeUrl()
    if (activeEditor.current !== visibleEditor || currentUrl !== visibleEditor.route) {
      if (readExpertRoute(currentUrl).id === expert.id) detail.reload()
      return
    }
    if (!visibleEditor.expert) {
      open(expertUrl(expert.id, expert.folderId))
      return
    }
    detail.update(current => ({ ...expert, enabled: current.enabled, pinned: current.pinned }))
    if (!pinned && expert.folderId !== visibleEditor.expert.folderId) {
      open(expertUrl(expert.id, expert.folderId, false, tab))
      return
    }
    closeEditor()
  }

  function folderSaved(folder: ExpertFolder) {
    folders.reload()
    directory.reload()
    if (!visibleFolderEditor || activeUrl() !== visibleFolderEditor.route) return
    if (!visibleFolderEditor.folder) {
      setSearch('')
      open(expertUrl(undefined, folder.id))
    }
    setFolderEditor(undefined)
  }

  function removeExpertItem(target: ExpertDeleteTarget) {
    setDeletion({ route, target })
  }

  function removed(target: ExpertDeleteTarget) {
    setDeletion(undefined)
    const currentUrl = activeUrl()
    const active = isExpertRoute(currentUrl) ? readExpertRoute(currentUrl) : undefined
    directory.reload()
    if (target.kind === 'expert') {
      const expert = current?.id === target.id ? current : directory.data?.find(item => item.id === target.id)
      directory.update(items => items.filter(expert => expert.id !== target.id))
      optionsChanged()
      if (active?.id === target.id) {
        const destination = expert ? expert.folderId : active.folderId ?? undefined
        open(expertUrl(undefined, destination, active.pinned))
      } else if (currentUrl === route) requestAnimationFrame(() => main.current?.focus({ preventScroll: true }))
      return
    }

    const unclassify = (expert: Expert): Expert => expert.folderId === target.id
      ? { ...expert, folderId: null, category: '' } : expert
    folders.update(items => items.filter(folder => folder.id !== target.id))
    folders.reload()
    directory.update(items => items.map(unclassify))
    detail.update(unclassify)
    if (active?.folderId === target.id) open(active.id ? expertUrl(active.id, null, false, active.tab) : expertUrl())
    else if (currentUrl === route) requestAnimationFrame(() => main.current?.focus({ preventScroll: true }))
  }

  async function changePin(expert: Expert, pinned: boolean) {
    if (pinMutations.current.has(expert.id)) return
    const revision = currentSessionRevision()
    pinMutations.current.add(expert.id)
    setPendingPins(new Set(pinMutations.current))
    setPinError('')
    try {
      const updated = await expertApi.pin(expert.id, pinned)
      if (currentSessionRevision() !== revision) return
      directory.update(items => items.map(item => item.id === expert.id ? { ...item, pinned: updated.pinned } : item))
      if (id === expert.id && readExpertRoute(activeUrl()).id === expert.id) {
        detail.update(item => ({ ...item, pinned: updated.pinned }))
      }
      directory.reload()
    } catch (error) {
      if (currentSessionRevision() === revision) setPinError(errorText(error, '置顶状态保存失败，请重试。'))
    } finally {
      pinMutations.current.delete(expert.id)
      setPendingPins(new Set(pinMutations.current))
    }
  }

  function refreshExpertOptions() {
    optionsChanged()
    directory.reload()
  }

  function availabilityChanged(expert: Expert) {
    refreshExpertOptions()
    if (readExpertRoute(activeUrl()).id === expert.id) {
      detail.update(item => ({ ...item, enabled: expert.enabled }))
    }
    setStatus(previous => previous?.id === expert.id ? undefined : previous)
  }

  async function enableExpert(expert: Expert) {
    if (statusMutation.current) return
    const revision = currentSessionRevision()
    statusMutation.current = true
    setStatus({ id: expert.id, saving: true })
    try {
      const updated = await expertApi.availability(expert.id, true)
      if (revision !== currentSessionRevision()) return
      availabilityChanged(updated)
    } catch (error) {
      if (revision === currentSessionRevision()) {
        setStatus({ id: expert.id, saving: false, error: errorText(error, '专家状态更新失败。') })
      }
    } finally {
      statusMutation.current = false
    }
  }

  function closeManagement() {
    setManagement(previous => previous === visibleManagement ? undefined : previous)
  }

  const directoryLabel = pinned ? '置顶专家' : folder ? expertFolderName(folder) : '我的专家'
  const CategoryIcon = directoryGlyph(folder?.icon)
  const createInFolder = (folderId: string | null) => setEditor({ route, folderId })
  const create = () => createInFolder(assignedFolderId)
  const createFolder = () => setFolderEditor({ route })
  const editorForm = visibleEditor && <ExpertEditor expert={visibleEditor.expert} tab={tab} inline={inlineEditor}
    folders={savedFolders} defaultFolderId={visibleEditor.folderId ?? undefined}
    capabilities={bindings.data} capabilityError={bindings.error} retryCapabilities={bindings.reload}
    close={closeEditor} saved={saved} />
  return <>
    <ExpertSidebar items={directory.data} folders={folderItems} selection={sidebarSelection} pendingPins={pendingPins}
      changePin={(expert, pinned) => void changePin(expert, pinned)} navigate={open} collapse={collapseMenu}
      create={create} createInFolder={createInFolder} createFolder={createFolder} remove={removeExpertItem} menu={menu} />
    {sidebarOpen && <button className="mobile-backdrop" type="button" aria-label="关闭二级菜单" onClick={collapseMenu} />}
    <main className="workspace-main" ref={main} tabIndex={-1}>
      {!sidebarOpen && <div className="restore-tools">
        <button type="button" className="icon-button" aria-label="展开二级菜单" title="展开二级菜单"
          aria-expanded="false" onClick={expandMenu} ref={reopen}><PanelLeftOpen size={19} /></button>
      </div>}
      <div className="expert-workspace" ref={scrollArea}>
        <div className="expert-content">
          {pinError && <p className="expert-error" role="alert">{pinError}</p>}
          {market ? <ExpertMarketWorkspace id={id} tab={tab} navigate={open} selectTab={selectTab}
            changed={refreshExpertOptions} filters={marketFilters} setFilters={setMarketFilters}
            access={directoryExpert && {
              pinned: directoryExpert.pinned, pinPending: pendingPins.has(directoryExpert.id),
              version: directoryExpert.version, enabled: directoryExpert.enabled,
              pin: () => void changePin(directoryExpert, !directoryExpert.pinned),
              startChat: () => startChat(directoryExpert.id),
            }} />
            : id ? (current ? <ExpertDetail expert={current} capabilities={bindings.data} capabilityError={bindings.error}
              tab={tab} tabUrl={value => expertUrl(current.id, folderId ?? undefined, pinned, value)} navigate={selectTab}
              busy={!!currentStatus?.saving} statusError={currentStatus?.error}
              pinned={currentPinned} pinPending={pendingPins.has(current.id)} pin={() => void changePin(current, !currentPinned)}
              edit={() => setEditor({ route, expert: current })} startChat={() => startChat(current.id)}
              toggle={() => current.enabled ? setManagement({ kind: 'disable', route, expert: current }) : void enableExpert(current)}
              share={() => setManagement({ kind: 'share', route, expert: current })}
              managePublication={() => setManagement({ kind: 'publication', route, expert: current })}
              delist={publication.data?.state === 'listed'
                ? () => setManagement({ kind: 'delist', route, expert: current }) : undefined}
              uninstall={() => setManagement({ kind: 'uninstall', route, expert: current })}
              editButton={editButton} overviewEditor={inlineEditor && editorForm}
              remove={() => removeExpertItem({ kind: 'expert', id: current.id, name: current.name })}
              pinnedDirectoryLink={pinned && <InternalLink className="expert-button" href={expertUrl(undefined, undefined, true)} navigate={open}>
                <ArrowLeft size={16} aria-hidden="true" />返回置顶专家
              </InternalLink>} />
            : <ExpertStatus error={detail.error} reload={detail.reload} label="正在加载专家…" />) : folderId && !folder ? <ExpertStatus
            error={isLegacyFolder ? legacyFolder.error : folders.error ?? (folders.data ? '找不到此业务分类。' : undefined)}
            reload={isLegacyFolder ? legacyFolder.reload : folders.reload} label="正在加载业务分类…" /> : <>
            <header className="expert-page-header">
              <div className="expert-directory-heading">
                {folder && <span className="expert-glyph"><CategoryIcon size={22} aria-hidden="true" /></span>}
                <h1>{directoryLabel}</h1>
              </div>
              <div className="expert-actions">
                {folder?.canManage && <>
                  <button type="button" className="expert-button"
                    onClick={() => setFolderEditor({ route, folder })}>编辑分类</button>
                  <button type="button" className="expert-button expert-delete-action" aria-haspopup="dialog"
                    onClick={() => removeExpertItem({ kind: 'category', id: folder.id, name: expertFolderName(folder) })}>
                    <Trash2 size={16} aria-hidden="true" />删除分类
                  </button>
                </>}
                {!pinned && !folder && <button type="button" className="expert-button" onClick={createFolder}>
                  <FolderPlus size={17} />新建分类
                </button>}
                <button type="button" className="expert-button solid-button" onClick={create}>
                  <Plus size={17} />新增专家
                </button>
              </div>
            </header>
            {folder?.description && <p className="expert-category-description">{folder.description}</p>}
            <label className="search-field expert-search">
              <Search size={17} aria-hidden="true" />
              <input type="search" aria-label="搜索专家" placeholder="搜索名称或代号" value={search}
                onChange={(event) => setSearch(event.target.value)} />
            </label>
            {showFolders && folders.error && <ExpertStatus error={folders.error} reload={folders.reload} label="" />}
            {results ? results.length || showFolders ? <ul className={folder ? 'expert-list expert-card-list' : 'expert-list'}>
              {showFolders && folderItems.map(folder => <CategoryCard key={folder.id} folder={folder} navigate={open} />)}
              {results.map(expert => <DirectoryExpertCard key={expert.id} expert={expert} pinned={pinned}
                inCategory={!!folder} capabilityCatalog={bindings.data} navigate={open} />)}
            </ul> : <p className="expert-empty" role="status">{query ? '未找到匹配的专家' : pinned ? '暂无置顶专家' : folder ? '此分类暂无专家' : '暂无专家'}</p>
              : <ExpertStatus error={directory.error} reload={directory.reload} label="正在加载专家目录…" />}
            {categoryHasBindings && bindings.error && <p className="expert-error" role="alert">
              {bindings.error} <button type="button" className="text-button" onClick={bindings.reload}>重新加载</button>
            </p>}
          </>}
        </div>
      </div>
      {!inlineEditor && editorForm}
      {visibleFolderEditor && <ExpertFolderDialog folder={visibleFolderEditor.folder}
        close={() => setFolderEditor(undefined)} saved={folderSaved} />}
      {visibleDeletion && <ExpertDeleteDialog key={visibleDeletion.id} target={visibleDeletion}
        close={() => setDeletion(undefined)} removed={removed} />}
      {visibleManagement?.kind === 'share' && <ExpertShareDialog expert={visibleManagement.expert}
        close={closeManagement} changed={refreshExpertOptions} />}
      {visibleManagement?.kind === 'publication' && <ExpertPublicationDialog expert={visibleManagement.expert}
        request={publication} close={closeManagement} changed={refreshExpertOptions} />}
      {visibleManagement?.kind === 'delist' && <ExpertDelistDialog expert={visibleManagement.expert}
        request={publication} close={closeManagement} changed={refreshExpertOptions} />}
      {visibleManagement?.kind === 'disable' && <ExpertDisableDialog expert={visibleManagement.expert}
        close={closeManagement} disabled={expert => { availabilityChanged(expert); closeManagement() }} />}
      {visibleManagement?.kind === 'uninstall' && <ExpertUninstallDialog expert={visibleManagement.expert}
        close={closeManagement} removed={() => {
          refreshExpertOptions()
          closeManagement()
          if (readExpertRoute(activeUrl()).id !== visibleManagement.expert.id) return
          if (visibleManagement.expert.source === 'market') {
            open(expertUrl())
            return
          }
          detail.update(expert => ({ ...expert, installedVersion: null }))
          detail.reload()
        }} />}
    </main>
  </>
}

function DirectoryExpertCard({ expert, pinned, inCategory, capabilityCatalog, navigate }: {
  expert: Expert; pinned: boolean; inCategory: boolean; capabilityCatalog?: ExpertCapabilities; navigate: Navigate
}) {
  const source = expert.source && expertSourceLabels[expert.source]
  const metadata = <>{expert.code}{source && ` · ${source}`}</>
  const href = expertUrl(expert.id, expert.folderId, pinned)
  if (inCategory) return <ExpertCard expert={expert} href={href} navigate={navigate} heading="h2" metadata={metadata}
    capabilities={visibleCardCapabilities(expert, capabilityCatalog)} />

  const Icon = expertGlyph(expert.icon)
  return <li>
    <InternalLink className="expert-card" href={href} navigate={navigate} aria-label={expert.name}>
      <span className="expert-glyph"><Icon size={22} aria-hidden="true" /></span>
      <div className="expert-card-copy">
        <h2>{expert.name}</h2><div className="expert-code">{metadata}</div>
        {expert.description && <p>{expert.description}</p>}
      </div>
      {!expert.enabled && <span className="expert-state">已停用</span>}
    </InternalLink>
  </li>
}

function visibleCardCapabilities(expert: Expert, catalog?: ExpertCapabilities) {
  if (!expert.canManage && !expert.builtin) return
  if (!expert.skillIds.length && !expert.pluginIds.length) return { skills: [], plugins: [] }
  if (!catalog) return

  const names = (ids: string[], options: ExpertCapabilities['skills']) => {
    const visible = ids.map(id => options.find(option => option.id === id)?.name).filter(name => name !== undefined)
    return [...new Set(visible)]
  }
  return { skills: names(expert.skillIds, catalog.skills), plugins: names(expert.pluginIds, catalog.plugins) }
}

function CategoryCard({ folder, navigate }: { folder: ExpertFolder; navigate: Navigate }) {
  const Icon = directoryGlyph(folder.icon)
  const descriptionId = `expert-category-description-${folder.id}`
  const name = expertFolderName(folder)
  return <li>
    <InternalLink className="expert-card" href={expertUrl(undefined, folder.id)} navigate={navigate}
      aria-label={name} aria-describedby={folder.description ? descriptionId : undefined}>
      <span className="expert-glyph"><Icon size={22} aria-hidden="true" /></span>
      <div className="expert-card-copy">
        <h2>{name}</h2>
        {folder.description && <p id={descriptionId}>{folder.description}</p>}
      </div>
    </InternalLink>
  </li>
}

function ExpertStatus({ error, reload, label }: { error?: string; reload: () => void; label: string }) {
  return error ? <div className="expert-empty">
    <p role="alert">{error}</p><button type="button" className="text-button" onClick={reload}>重新加载</button>
  </div> : <p className="expert-empty" role="status">{label}</p>
}

function ExpertDetail({
  expert, capabilities, capabilityError, busy, statusError, pinned, pinPending, pin, edit, toggle, share, managePublication, delist, uninstall, startChat,
  remove, pinnedDirectoryLink,
  tab, tabUrl, navigate, editButton, overviewEditor,
}: {
  expert: Expert
  capabilities?: ExpertCapabilities
  capabilityError?: string
  busy: boolean
  statusError?: string
  pinned: boolean
  pinPending: boolean
  pin: () => void
  edit: () => void
  toggle: () => void
  share: () => void
  managePublication: () => void
  delist?: () => void
  uninstall: () => void
  startChat: () => void
  remove: () => void
  pinnedDirectoryLink?: ReactNode
  tab: ExpertTab
  tabUrl: (tab: ExpertTab) => string
  navigate: Navigate
  editButton: Ref<HTMLButtonElement>
  overviewEditor?: ReactNode
}) {
  const categoryName = expert.folderId && expert.category
    ? expertFolderName({ id: expert.folderId, name: expert.category })
    : expert.category || defaultExpertFolder.name
  const editTitle = tab === 'bindings' ? '编辑技能与插件' : '编辑基本信息'
  const source = expert.source && expertSourceLabels[expert.source]
  const installed = expert.installedVersion != null || expert.source === 'market'
  return <ExpertDetailView expert={expert} tab={tab} tabUrl={tabUrl} navigate={navigate} statusError={statusError}
    metadata={<>{expert.code} · {categoryName}{source && ` · ${source}`}
      {expert.installedVersion != null && ` · 安装版本 v${expert.installedVersion}`}</>}
    actions={<>
      {pinnedDirectoryLink}
      <ExpertPinButton pinned={pinned} pending={pinPending} onClick={pin} />
      {expert.canManage && <>
        <button type="button" className="expert-button" ref={editButton} disabled={busy || !!overviewEditor}
          aria-haspopup={tab === 'bindings' ? 'dialog' : undefined} title={editTitle} onClick={edit}>
          <PencilLine size={16} aria-hidden="true" />编辑
        </button>
        <button type="button" className="expert-button" disabled={busy || !!overviewEditor}
          aria-haspopup="dialog" onClick={share}><Share2 size={16} aria-hidden="true" />分享</button>
      </>}
      {(expert.canManage || installed) && <ExpertMoreActions expert={expert} installed={installed}
        disabled={busy || !!overviewEditor} managePublication={managePublication} delist={delist}
        toggle={toggle} remove={remove} uninstall={uninstall} />}
      <ExpertStartChatButton disabled={!expert.enabled || busy} onClick={startChat} />
    </>}
    overview={overviewEditor || <div className="expert-form-controls">
      <ExpertBasicFields values={expert} categoryName={categoryName} />
    </div>}
    bindings={!expert.canManage && !expert.builtin ? <p className="expert-no-resources">绑定配置仅创建者可见。</p> : <>
      <ExpertResources label="绑定技能" ids={expert.skillIds} available={capabilities?.skills} error={capabilityError} />
      <ExpertResources label="绑定插件" ids={expert.pluginIds} available={capabilities?.plugins} error={capabilityError} />
    </>} />
}

function ExpertMoreActions({ expert, installed, disabled, managePublication, delist, toggle, remove, uninstall }: {
  expert: Pick<Expert, 'enabled' | 'canManage'>
  installed: boolean
  disabled: boolean
  managePublication: () => void
  delist?: () => void
  toggle: () => void
  remove: () => void
  uninstall: () => void
}) {
  const AvailabilityIcon = expert.enabled ? CirclePause : CirclePlay

  function choose(button: HTMLButtonElement, action: () => void) {
    const details = button.closest('details')
    if (details) {
      details.open = false
      details.querySelector('summary')?.focus()
    }
    action()
  }

  return <details className="expert-more-actions" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
  }} onKeyDown={event => {
    if (event.key !== 'Escape' || !event.currentTarget.open) return
    event.currentTarget.open = false
    event.currentTarget.querySelector('summary')?.focus()
    event.stopPropagation()
  }}>
    <summary className="expert-button"><Ellipsis size={16} aria-hidden="true" />更多</summary>
    <div>
      {expert.canManage && <>
        <button type="button" disabled={disabled} aria-haspopup="dialog"
          onClick={event => choose(event.currentTarget, managePublication)}><Store size={16} aria-hidden="true" />上架</button>
        {delist && <button type="button" disabled={disabled} aria-haspopup="dialog"
          onClick={event => choose(event.currentTarget, delist)}><Archive size={16} aria-hidden="true" />下架</button>}
        <button type="button" disabled={disabled} aria-haspopup={expert.enabled ? 'dialog' : undefined}
          onClick={event => choose(event.currentTarget, toggle)}>
          <AvailabilityIcon size={16} aria-hidden="true" />{expert.enabled ? '停用' : '启用'}
        </button>
      </>}
      {installed && <button type="button" disabled={disabled} aria-haspopup="dialog"
        onClick={event => choose(event.currentTarget, uninstall)}><PackageMinus size={16} aria-hidden="true" />移除安装</button>}
      {expert.canManage && <button type="button" className="expert-delete-action" disabled={disabled} aria-haspopup="dialog"
        onClick={event => choose(event.currentTarget, remove)}><Trash2 size={16} aria-hidden="true" />删除</button>}
    </div>
  </details>
}

function ExpertResources({ label, ids, available, error }: {
  label: string; ids: string[]; available?: ExpertCapabilities['skills']; error?: string
}) {
  const items = ids.map(id => {
    const option = available?.find(item => item.id === id)
    return { key: id, name: option?.name ?? id, caption: option?.version ?? (available ? '不可用' : error ? '状态待确认' : '加载中') }
  })
  return <ExpertDetailResources label={label} items={items} />
}
