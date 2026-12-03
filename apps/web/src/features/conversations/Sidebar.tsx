import { useEffect, useRef, useState } from 'react'
import type { Conversation, Home, Project } from '@agent-server/protocol'
import { Archive, ChevronDown, ChevronRight, PanelLeftClose, PencilLine, Pin, PinOff, Search } from 'lucide-react'
import { projectGlyph } from '../projects/model'
import { api, errorText } from '../../api/client'
import { conversationUrl, InternalLink, type Navigate } from '../../app/navigation'

export interface SidebarProps {
  home?: Home
  active?: string
  revision: number
  newChatActive: boolean
  navigation: Navigate
  newProjectChat: (project: Project) => void
  search: () => void
  collapse: () => void
  changeView: (conversation: Conversation, state: { pinned?: boolean; archived?: boolean }) => void
}

export function Sidebar({ home, active, revision, newChatActive, navigation, newProjectChat, search, collapse, changeView }: SidebarProps) {
  const [projectsOpen, setProjectsOpen] = useState(true)
  const [recentOpen, setRecentOpen] = useState(false)
  const row = (conversation: Conversation) => <ConversationRow conversation={conversation}
    active={active === conversation.id} navigation={navigation} changeView={changeView} key={conversation.id} />
  return <aside className="sidebar" aria-label="首页菜单">
    <header className="sidebar-header">
      <h2>首页</h2>
      <div className="sidebar-actions">
        <button className="icon-button" type="button" onClick={search} aria-label="搜索聊天" title="搜索聊天">
          <Search size={18} />
        </button>
        <button className="icon-button" type="button" onClick={collapse} aria-label="收起二级菜单" title="收起二级菜单"
          aria-expanded="true"><PanelLeftClose size={18} /></button>
      </div>
    </header>
    <div className="sidebar-scroll">
      <InternalLink className="sidebar-item new-link" href="/" navigate={navigation} aria-current={newChatActive ? 'page' : undefined}>
        <PencilLine size={17} />新聊天
      </InternalLink>
      {!!home?.pinned.length && <section className="sidebar-section" aria-label="置顶">
        <h3>置顶</h3>
        <ConversationList initial={home.pinned} view="pinned" revision={revision} render={row} />
      </section>}
      {!!home?.projects.length && <section className="sidebar-section">
        <button type="button" className="section-toggle" aria-expanded={projectsOpen}
          onClick={() => setProjectsOpen((value) => !value)}>项目<ChevronDown size={14} /></button>
        <div hidden={!projectsOpen}>
          {home.projects.map((project) => <ProjectFolder project={project} key={project.id}
            revision={revision} render={row} newChat={() => newProjectChat(project)} />)}
        </div>
      </section>}
      <section className="sidebar-section">
        <button type="button" className="section-toggle" aria-expanded={recentOpen}
          onClick={() => setRecentOpen((value) => !value)}>最近<ChevronDown size={14} /></button>
        <div hidden={!recentOpen}>
          {home?.recent.length
            ? <ConversationList initial={home.recent} view="recent" revision={revision} render={row} />
            : <p className="sidebar-empty">还没有会话</p>}
        </div>
      </section>
    </div>
  </aside>
}

function ConversationRow({ conversation, active, navigation, changeView }: {
  conversation: Conversation
  active: boolean
  navigation: Navigate
  changeView: SidebarProps['changeView']
}) {
  return <div className={'sidebar-row conversation-row' + (active ? ' selected' : '')}>
    <InternalLink href={conversationUrl(conversation.id)} navigate={navigation} title={conversation.title}
      aria-current={active ? 'page' : undefined}>{conversation.title}</InternalLink>
    <div className="row-actions">
      <button type="button" className="icon-button" title={conversation.pinned ? '取消置顶' : '置顶'}
        aria-label={conversation.pinned ? '取消置顶' : '置顶'}
        onClick={() => changeView(conversation, { pinned: !conversation.pinned })}>
        {conversation.pinned ? <PinOff size={15} /> : <Pin size={15} />}
      </button>
      <button type="button" className="icon-button" title="归档" aria-label="归档"
        onClick={() => changeView(conversation, { archived: true })}><Archive size={15} /></button>
    </div>
  </div>
}

type Renderer = (conversation: Conversation) => React.ReactNode

function ConversationList({ initial, revision, view, id, render }: {
  initial?: Conversation[]
  revision: number
  view: 'recent' | 'pinned' | 'project'
  id?: string
  render: Renderer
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
      const firstPage = page ?? await api.conversations(view, id, undefined, signal)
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

  const items = page?.items ?? initial
  const more = page ? !!page.nextCursor : (initial?.length ?? 0) >= 20
  return <>
    {items?.map(render)}
    {busy && <p className="sidebar-empty" role="status">正在加载…</p>}
    {!busy && !error && !items?.length && <p className="sidebar-empty">还没有会话</p>}
    {!busy && more && <button className="sidebar-more" type="button" onClick={() => void showMore()}>展开显示</button>}
    {error && <div className="sidebar-empty" role="alert">{error} <button className="text-button" type="button"
      onClick={() => setRetry((value) => value + 1)}>重试</button></div>}
  </>
}

function ProjectFolder({ project, revision, render, newChat }: { project: Project; revision: number; render: Renderer; newChat: () => void }) {
  const [open, setOpen] = useState(false)
  const Icon = projectGlyph(project.icon)
  return <div className="project-folder">
    <div className="project-folder-row">
      <button className="sidebar-item folder-toggle" type="button" aria-expanded={open}
        onClick={() => setOpen((value) => !value)}>
        <Icon size={17} /><span>{project.name}</span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      <button className="icon-button project-new-chat" type="button" title="新建聊天"
        aria-label={`在${project.name}中新建聊天`} onClick={newChat}><PencilLine size={15} /></button>
    </div>
    {open && <div className="project-conversations">
      <ConversationList view="project" id={project.id} revision={revision} render={render} />
    </div>}
  </div>
}
