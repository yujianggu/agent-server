import { useRef, useState } from 'react'
import { ArrowLeft, Folder, FolderPlus, GraduationCap, MessageSquare, PanelLeftOpen, Pin, PinOff, Plus, Search, Trash2 } from 'lucide-react'
import type { Expert, ExpertCapabilities, ExpertFolder } from '@agent-server/protocol'
import { currentSessionRevision, errorText } from '../../api/client'
import { InternalLink, type Navigate } from '../../app/navigation'
import { expertApi } from './api'
import { ExpertDeleteDialog, type ExpertDeleteTarget } from './ExpertDeleteDialog'
import { ExpertEditor } from './ExpertEditor'
import { ExpertFolderDialog } from './ExpertFolderDialog'
import { ExpertSidebar } from './ExpertSidebar'
import { expertUrl, isExpertRoute, readExpertRoute } from './model'
import { useExpertRequest } from './queries'
import './experts.css'

const loadDirectory = (_: null, signal: AbortSignal) => expertApi.list(signal)
const loadFolders = (_: null, signal: AbortSignal) => expertApi.folders(signal)
const loadCapabilities = (_: null, signal: AbortSignal) => expertApi.capabilities(signal)
const loadExpert = (id: string, signal: AbortSignal) => expertApi.detail(id, signal)
const activeUrl = () => window.location.pathname + window.location.search

export function ExpertWorkspace({ route, sidebarOpen, openSidebar, closeSidebar, navigate, startChat, optionsChanged }: {
  route: string
  sidebarOpen: boolean
  openSidebar: () => void
  closeSidebar: () => void
  navigate: Navigate
  startChat: (id: string) => void
  optionsChanged: () => void
}) {
  const selection = readExpertRoute(route)
  const { id, folderId, pinned } = selection
  const [search, setSearch] = useState('')
  const [editor, setEditor] = useState<{ route: string; expert?: Expert }>()
  const [folderEditor, setFolderEditor] = useState<{ route: string; folder?: ExpertFolder }>()
  const [deletion, setDeletion] = useState<{ route: string; target: ExpertDeleteTarget }>()
  const [pendingPins, setPendingPins] = useState<ReadonlySet<string>>(new Set())
  const [pinError, setPinError] = useState('')
  const [status, setStatus] = useState<{ id: string; saving: boolean; error?: string }>()
  const statusMutation = useRef(false)
  const pinMutations = useRef(new Set<string>())
  const main = useRef<HTMLElement>(null)
  const menu = useRef<HTMLElement>(null)
  const reopen = useRef<HTMLButtonElement>(null)
  const visibleEditor = editor?.route === route ? editor : undefined
  const visibleFolderEditor = folderEditor?.route === route ? folderEditor : undefined
  const visibleDeletion = deletion?.route === route ? deletion.target : undefined
  const folders = useExpertRequest(true, null, loadFolders, '业务分类加载失败。')
  const folderItems = folders.data ?? []
  const folder = folderItems.find(item => item.id === folderId)
  const directory = useExpertRequest(true, null, loadDirectory, '专家目录加载失败。')
  const detail = useExpertRequest(!!id, id ?? '', loadExpert, '专家详情加载失败。')
  const bindings = useExpertRequest(!!id || !!visibleEditor, null, loadCapabilities, '可绑定资源加载失败。')
  const current = detail.data
  const currentPinned = directory.data?.find(expert => expert.id === id)?.pinned ?? current?.pinned ?? false
  const currentStatus = current && status?.id === current.id ? status : undefined
  const query = search.trim().toLowerCase()
  const showFolders = !folderId && !pinned && !query
  const results = directory.data?.filter(expert =>
    (pinned ? expert.pinned : (!folderId && !!query) || expert.folderId === folderId)
    && [expert.name, expert.code].some(value => value.toLowerCase().includes(query)))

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
    if (next.folderId !== folderId || next.pinned !== pinned) setSearch('')
    setEditor(undefined)
    setFolderEditor(undefined)
    setDeletion(undefined)
    setPinError('')
    navigate(path)
    requestAnimationFrame(() => main.current?.focus({ preventScroll: true }))
  }

  function saved(expert: Expert) {
    optionsChanged()
    directory.reload()
    if (!visibleEditor || activeUrl() !== visibleEditor.route) return
    if (visibleEditor.expert) {
      detail.accept(expert)
      if (!pinned && expert.folderId !== folderId) open(expertUrl(expert.id, expert.folderId))
    } else open(expertUrl(expert.id, expert.folderId))
    setEditor(undefined)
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
      directory.update(items => items.filter(expert => expert.id !== target.id))
      optionsChanged()
      if (active?.id === target.id) open(expertUrl(undefined, active.folderId, active.pinned))
      else if (currentUrl === route) requestAnimationFrame(() => main.current?.focus({ preventScroll: true }))
      return
    }

    const unclassify = (expert: Expert): Expert => expert.folderId === target.id
      ? { ...expert, folderId: null, category: '' } : expert
    folders.update(items => items.filter(folder => folder.id !== target.id))
    folders.reload()
    directory.update(items => items.map(unclassify))
    detail.update(unclassify)
    if (active?.folderId === target.id) open(expertUrl(active.id))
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
      if (id === expert.id && activeUrl() === route) detail.update(item => ({ ...item, pinned: updated.pinned }))
      directory.reload()
    } catch (error) {
      if (currentSessionRevision() === revision) setPinError(errorText(error, '置顶状态保存失败，请重试。'))
    } finally {
      pinMutations.current.delete(expert.id)
      setPendingPins(new Set(pinMutations.current))
    }
  }

  async function toggleStatus(expert: Expert) {
    if (statusMutation.current) return
    const revision = currentSessionRevision()
    statusMutation.current = true
    setStatus({ id: expert.id, saving: true })
    try {
      const updated = await expertApi.update(expert.id, { enabled: !expert.enabled })
      if (revision !== currentSessionRevision()) return
      optionsChanged()
      directory.reload()
      if (activeUrl() === route) detail.accept(updated)
      setStatus(undefined)
    } catch (error) {
      if (revision === currentSessionRevision()) {
        setStatus({ id: expert.id, saving: false, error: errorText(error, '专家状态更新失败。') })
      }
    } finally {
      statusMutation.current = false
    }
  }

  const directoryLabel = pinned ? '置顶专家' : folder?.name ?? '全部专家'
  const create = () => setEditor({ route })
  const createFolder = () => setFolderEditor({ route })
  return <>
    <ExpertSidebar items={directory.data} folders={folderItems} selection={selection} pendingPins={pendingPins}
      changePin={(expert, pinned) => void changePin(expert, pinned)} navigate={open} collapse={collapseMenu}
      create={create} createFolder={createFolder} remove={removeExpertItem} menu={menu} />
    {sidebarOpen && <button className="mobile-backdrop" type="button" aria-label="关闭二级菜单" onClick={collapseMenu} />}
    <main className="workspace-main" ref={main} tabIndex={-1}>
      {!sidebarOpen && <div className="restore-tools">
        <button type="button" className="icon-button" aria-label="展开二级菜单" title="展开二级菜单"
          aria-expanded="false" onClick={expandMenu} ref={reopen}><PanelLeftOpen size={19} /></button>
      </div>}
      <div className="expert-workspace">
        <div className="expert-content">
          {pinError && <p className="expert-error" role="alert">{pinError}</p>}
          {id ? <>
            <InternalLink className="expert-back" href={expertUrl(undefined, current ? current.folderId : folderId, pinned)} navigate={open}>
              <ArrowLeft size={17} />{pinned ? '返回置顶专家' : '返回专家目录'}
            </InternalLink>
            {current ? <ExpertDetail expert={current} capabilities={bindings.data} capabilityError={bindings.error}
              busy={!!currentStatus?.saving} statusError={currentStatus?.error}
              pinned={currentPinned} pinPending={pendingPins.has(current.id)} pin={() => void changePin(current, !currentPinned)}
              edit={() => setEditor({ route, expert: current })} toggle={() => void toggleStatus(current)} startChat={() => startChat(current.id)}
              remove={() => removeExpertItem({ kind: 'expert', id: current.id, name: current.name })} />
              : <ExpertStatus error={detail.error} reload={detail.reload} label="正在加载专家…" />}
          </> : folderId && !folder ? <ExpertStatus
            error={folders.error ?? (folders.data ? '找不到此业务分类。' : undefined)}
            reload={folders.reload} label="正在加载业务分类…" /> : <>
            <header className="expert-page-header">
              <h1>{directoryLabel}</h1>
              <div className="expert-actions">
                {folder?.canManage && <>
                  <button type="button" className="expert-button"
                    onClick={() => setFolderEditor({ route, folder })}>重命名分类</button>
                  <button type="button" className="expert-button expert-delete-action" aria-haspopup="dialog"
                    onClick={() => removeExpertItem({ kind: 'category', id: folder.id, name: folder.name })}>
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
            <label className="search-field expert-search">
              <Search size={17} aria-hidden="true" />
              <input type="search" aria-label="搜索专家" placeholder="搜索名称或代号" value={search}
                onChange={(event) => setSearch(event.target.value)} />
            </label>
            {showFolders && folders.error && <ExpertStatus error={folders.error} reload={folders.reload} label="" />}
            {results ? results.length || (showFolders && folderItems.length) ? <ul className="expert-list">
              {showFolders && folderItems.map(folder => <li key={folder.id}>
                <InternalLink className="expert-card expert-folder-card" href={expertUrl(undefined, folder.id)} navigate={open}>
                  <span className="expert-glyph"><Folder size={22} aria-hidden="true" /></span>
                  <div className="expert-card-copy"><h2>{folder.name}</h2></div>
                </InternalLink>
              </li>)}
              {results.map(expert => <li key={expert.id}>
                <InternalLink className="expert-card" href={expertUrl(expert.id, expert.folderId, pinned)} navigate={open} aria-label={expert.name}>
                  <span className="expert-glyph"><GraduationCap size={22} /></span>
                  <div className="expert-card-copy">
                    <h2>{expert.name}</h2><div className="expert-code">{expert.code}</div>
                    {expert.description && <p>{expert.description}</p>}
                  </div>
                  {!expert.enabled && <span className="expert-state">已停用</span>}
                </InternalLink>
              </li>)}
            </ul> : <p className="expert-empty" role="status">{query ? '未找到匹配的专家' : pinned ? '暂无置顶专家' : folder ? '此分类暂无专家' : '暂无专家'}</p>
              : <ExpertStatus error={directory.error} reload={directory.reload} label="正在加载专家目录…" />}
          </>}
        </div>
      </div>
      {visibleEditor && <ExpertEditor expert={visibleEditor.expert} folders={folderItems} defaultFolderId={folderId ?? undefined}
        capabilities={bindings.data} capabilityError={bindings.error} retryCapabilities={bindings.reload}
        close={() => setEditor(undefined)} saved={saved} />}
      {visibleFolderEditor && <ExpertFolderDialog folder={visibleFolderEditor.folder}
        close={() => setFolderEditor(undefined)} saved={folderSaved} />}
      {visibleDeletion && <ExpertDeleteDialog key={visibleDeletion.id} target={visibleDeletion}
        close={() => setDeletion(undefined)} removed={removed} />}
    </main>
  </>
}

function ExpertStatus({ error, reload, label }: { error?: string; reload: () => void; label: string }) {
  return error ? <div className="expert-empty">
    <p role="alert">{error}</p><button type="button" className="text-button" onClick={reload}>重新加载</button>
  </div> : <p className="expert-empty" role="status">{label}</p>
}

function ExpertDetail({ expert, capabilities, capabilityError, busy, statusError, pinned, pinPending, pin, edit, toggle, startChat, remove }: {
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
  startChat: () => void
  remove: () => void
}) {
  return <>
    <header className="expert-page-header expert-detail-header">
      <span className="expert-glyph"><GraduationCap size={25} /></span>
      <div className="expert-detail-heading">
        <h1>{expert.name}</h1>
        <p className="expert-code">{[expert.code, expert.category].filter(Boolean).join(' · ')}</p>
      </div>
      {!expert.enabled && <span className="expert-state">已停用</span>}
    </header>
    <div className="expert-actions">
      <button type="button" className="expert-button solid-button" disabled={!expert.enabled || busy} onClick={startChat}>
        <MessageSquare size={16} />开始对话
      </button>
      <button type="button" className="expert-button" disabled={pinPending} onClick={pin}>
        {pinned ? <PinOff size={16} /> : <Pin size={16} />}{pinned ? '取消置顶' : '置顶'}
      </button>
      {expert.canManage && <>
        <button type="button" className="expert-button" disabled={busy} onClick={edit}>编辑</button>
        <button type="button" className="expert-button" disabled={busy} onClick={toggle}>{expert.enabled ? '停用' : '启用'}</button>
        <button type="button" className="expert-button expert-delete-action" disabled={busy}
          aria-haspopup="dialog" onClick={remove}><Trash2 size={16} aria-hidden="true" />删除专家</button>
      </>}
    </div>
    {statusError && <p className="expert-error" role="alert">{statusError}</p>}
    <div className="expert-detail-block">
      {expert.description && <section><h2>描述</h2><p>{expert.description}</p></section>}
      {expert.instruction && <section><h2>专家指令</h2><p>{expert.instruction}</p></section>}
      <ExpertResources label="绑定技能" ids={expert.skillIds} available={capabilities?.skills} error={capabilityError} />
      <ExpertResources label="绑定插件" ids={expert.pluginIds} available={capabilities?.plugins} error={capabilityError} />
    </div>
  </>
}

function ExpertResources({ label, ids, available, error }: {
  label: string; ids: string[]; available?: ExpertCapabilities['skills']; error?: string
}) {
  return <section>
    <h2>{label}</h2>
    {ids.length ? <ul className="expert-resources">{ids.map((id) => {
      const option = available?.find((item) => item.id === id)
      return <li key={id}><span>{option?.name ?? id}</span><small>{option?.version ?? (available ? '不可用' : error ? '状态待确认' : '加载中')}</small></li>
    })}</ul> : <p className="expert-no-resources">未绑定</p>}
  </section>
}
