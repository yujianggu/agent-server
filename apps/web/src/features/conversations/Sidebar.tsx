import { useEffect, useId, useRef, useState } from 'react'
import type { Conversation, Home, Project } from '@agent-server/protocol'
import { Archive, Clock3, Folder, MessageSquare, PanelLeftClose, Pencil, PencilLine, Pin, PinOff, Plus, Search, Trash2 } from 'lucide-react'
import { projectGlyph, projectLabel } from '../projects/model'
import { api, errorText } from '../../api/client'
import { conversationUrl, InternalLink, type Navigate } from '../../app/navigation'
import { chatUrl } from '../chat/routes'
import type { ConversationAction } from './ConversationActionDialog'

export interface SidebarProps {
  home?: Home
  active?: string
  revision: number
  newChatActive: boolean
  navigation: Navigate
  createProject: () => void
  newProjectChat: (project: Project) => void
  search: () => void
  collapse: () => void
  changeView: (conversation: Conversation, state: { pinned?: boolean; archived?: boolean }) => void
  openAction: (conversation: Conversation, action: ConversationAction) => void
}

export function Sidebar({ home, active, revision, newChatActive, navigation, createProject, newProjectChat, search, collapse, changeView, openAction }: SidebarProps) {
  const [projectsOpen, setProjectsOpen] = useState(true)
  const [personalOpen, setPersonalOpen] = useState(true)
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const [recentOpen, setRecentOpen] = useState(true)
  const personalId = useId()
  const pinnedId = useId()
  const projectsId = useId()
  const recentId = useId()
  const row = (conversation: Conversation, showProject = false) => <ConversationRow conversation={conversation}
    active={active === conversation.id} navigation={navigation} changeView={changeView} openAction={openAction}
    showProject={showProject} key={conversation.id} />
  const mixedRow = (conversation: Conversation) => row(conversation, true)
  return <aside className="sidebar home-sidebar" aria-label="聊天菜单">
    <header className="sidebar-header">
      <h2>聊天</h2>
      <div className="sidebar-actions">
        <button className="icon-button" type="button" onClick={search} aria-label="搜索聊天" title="搜索聊天">
          <Search size={18} />
        </button>
        <button className="icon-button" type="button" onClick={collapse} aria-label="收起二级菜单" title="收起二级菜单"
          aria-expanded="true"><PanelLeftClose size={18} /></button>
      </div>
    </header>
    <div className="sidebar-scroll">
      <InternalLink className="sidebar-item new-link" href={chatUrl()} navigate={navigation} aria-current={newChatActive ? 'page' : undefined}>
        <PencilLine size={17} />新聊天
      </InternalLink>
      {!!home?.pinned.length && <section className="sidebar-section sidebar-chat-group" aria-labelledby={pinnedId + '-label'}>
        <button id={pinnedId + '-label'} type="button" className="sidebar-item" aria-expanded={pinnedOpen}
          aria-controls={pinnedId} onClick={() => setPinnedOpen((value) => !value)}>
          <Pin size={17} aria-hidden="true" />置顶聊天
        </button>
        <div id={pinnedId} hidden={!pinnedOpen}>
          <ConversationList initial={{ items: home.pinned }} view="pinned" revision={revision} render={mixedRow} />
        </div>
      </section>}
      <section className="sidebar-section sidebar-chat-group" aria-labelledby={personalId + '-label'}>
        <button id={personalId + '-label'} type="button" className="sidebar-item" aria-expanded={personalOpen}
          aria-controls={personalId} onClick={() => setPersonalOpen((value) => !value)}>
          <MessageSquare size={17} aria-hidden="true" />个人聊天
        </button>
        <div id={personalId} hidden={!personalOpen}>
          {home && <ConversationList initial={home.personal} view="personal" revision={revision}
            render={row} emptyMessage="还没有个人聊天" />}
        </div>
      </section>
      <section className="sidebar-section" aria-labelledby={projectsId + '-label'}>
        <div className="sidebar-row home-projects-row">
          <button id={projectsId + '-label'} type="button" className="sidebar-row-link" aria-expanded={projectsOpen}
            aria-controls={projectsId} onClick={() => setProjectsOpen((value) => !value)}>
            <Folder size={17} aria-hidden="true" />项目聊天
          </button>
          <button type="button" className="icon-button sidebar-create-action" aria-label="新建项目" title="新建项目"
            aria-haspopup="dialog" onClick={createProject}>
            <Plus size={17} aria-hidden="true" />
          </button>
        </div>
        <div id={projectsId} hidden={!projectsOpen}>
          {home?.projects.map((project) => <ProjectFolder project={project} key={project.id}
            revision={revision} render={row} newChat={() => newProjectChat(project)} />)}
        </div>
      </section>
      <section className="sidebar-section sidebar-chat-group" aria-labelledby={recentId + '-label'}>
        <button id={recentId + '-label'} type="button" className="sidebar-item" aria-expanded={recentOpen}
          aria-controls={recentId} onClick={() => setRecentOpen((value) => !value)}>
          <Clock3 size={17} aria-hidden="true" />最近聊天
        </button>
        <div className="recent-chat-list" id={recentId} hidden={!recentOpen}>
          {home && <ConversationList initial={{ items: home.recent }} view="recent" revision={revision}
            render={mixedRow} emptyMessage="暂无最近聊天" />}
        </div>
      </section>
    </div>
  </aside>
}

function ConversationRow({ conversation, active, navigation, changeView, openAction, showProject }: {
  conversation: Conversation
  active: boolean
  navigation: Navigate
  changeView: SidebarProps['changeView']
  openAction: SidebarProps['openAction']
  showProject: boolean
}) {
  const projectName = projectLabel(conversation.projectName, conversation.projectKind)
  return <div className={'sidebar-row conversation-row' + (active ? ' selected' : '')}>
    <InternalLink className="sidebar-row-link" href={conversationUrl(conversation.id)} navigate={navigation}
      title={showProject ? `${conversation.title} · ${projectName}` : conversation.title}
      aria-current={active ? 'page' : undefined}>
      <span className="conversation-list-label">
        <span>{conversation.title}</span>
        {showProject && <small>{projectName}</small>}
      </span>
    </InternalLink>
    <div className="row-actions">
      <button type="button" className="icon-button" title={conversation.pinned ? '取消置顶' : '置顶'}
        aria-label={conversation.pinned ? '取消置顶' : '置顶'}
        onClick={() => changeView(conversation, { pinned: !conversation.pinned })}>
        {conversation.pinned ? <PinOff size={15} /> : <Pin size={15} />}
      </button>
      <button type="button" className="icon-button" title="归档" aria-label="归档"
        onClick={() => changeView(conversation, { archived: true })}><Archive size={15} /></button>
      <button type="button" className="icon-button" title="重命名" aria-label={`重命名「${conversation.title}」`}
        onClick={() => openAction(conversation, 'rename')}><Pencil size={15} /></button>
      <button type="button" className="icon-button chat-danger" title="永久删除" aria-label={`永久删除「${conversation.title}」`}
        onClick={() => openAction(conversation, 'delete')}><Trash2 size={15} /></button>
    </div>
  </div>
}

type Renderer = (conversation: Conversation) => React.ReactNode

function ConversationList({ initial, revision, view, id, render, emptyMessage = '还没有会话' }: {
  initial?: { items: Conversation[]; nextCursor?: string | null }
  revision: number
  view: 'personal' | 'pinned' | 'project' | 'recent'
  id?: string
  render: Renderer
  emptyMessage?: string
}) {
  const [page, setPage] = useState<{ items: Conversation[]; nextCursor: string | null }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const requested = useRef(!initial)
  const controllerRef = useRef<AbortController | undefined>(undefined)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    controllerRef.current = controller
    setError('')
    setBusy(false)
    if (requested.current) {
      setBusy(true)
      api.conversations(view, id, undefined, signal).then(
        (result) => { if (!signal.aborted) setPage(result) },
        (failure: unknown) => { if (!signal.aborted) setError(errorText(failure, '会话列表加载失败')) },
      ).finally(() => { if (!signal.aborted) setBusy(false) })
    }
    return () => controller.abort()
  }, [view, id, revision, retry])

  async function showMore() {
    const signal = controllerRef.current?.signal
    requested.current = true
    setBusy(true)
    setError('')
    try {
      const firstPage = page ?? (initial?.nextCursor !== undefined
        ? { items: initial.items, nextCursor: initial.nextCursor }
        : await api.conversations(view, id, undefined, signal))
      if (!firstPage.nextCursor) {
        if (!signal?.aborted) setPage(firstPage)
        return
      }
      const next = await api.conversations(view, id, firstPage.nextCursor, signal)
      if (signal?.aborted) return
      const byId = new Map([...firstPage.items, ...next.items].map((item) => [item.id, item]))
      setPage({ items: [...byId.values()], nextCursor: next.nextCursor })
    } catch (failure) {
      if (!signal?.aborted) setError(errorText(failure, '会话列表加载失败'))
    } finally {
      if (!signal?.aborted) setBusy(false)
    }
  }

  const items = (page ?? initial)?.items
  const nextCursor = (page ?? initial)?.nextCursor
  const more = nextCursor !== undefined ? nextCursor !== null : (initial?.items.length ?? 0) >= 20
  return <>
    {items?.map((item) => render(item))}
    {busy && <p className="sidebar-empty" role="status">正在加载…</p>}
    {!busy && !error && !items?.length && <p className="sidebar-empty">{emptyMessage}</p>}
    {!busy && more && <button className="sidebar-more" type="button" onClick={() => void showMore()}>展开显示</button>}
    {error && <div className="sidebar-empty" role="alert">{error} <button className="text-button" type="button"
      onClick={() => setRetry((value) => value + 1)}>重试</button></div>}
  </>
}

function ProjectFolder({ project, revision, render, newChat }: { project: Project; revision: number; render: Renderer; newChat: () => void }) {
  const [open, setOpen] = useState(false)
  const Icon = projectGlyph(project.icon)
  return <div className="project-folder">
    <div className="sidebar-row project-folder-row">
      <button className="folder-toggle" type="button" aria-expanded={open}
        onClick={() => setOpen((value) => !value)}>
        <span className="sidebar-row-link"><Icon size={16} aria-hidden="true" /><span>{project.name}</span></span>
      </button>
      <button className="icon-button project-new-chat" type="button" title="新建聊天"
        aria-label={`在${project.name}中新建聊天`} onClick={newChat}><PencilLine size={15} /></button>
    </div>
    {open && <div className="project-conversations">
      <ConversationList view="project" id={project.id} revision={revision} render={render} />
    </div>}
  </div>
}
