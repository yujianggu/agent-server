import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Archive, ArchiveRestore, ArrowDown, Check, Copy, Info, MoreHorizontal, Pin, PinOff, Save, Share } from 'lucide-react'
import type { Conversation, ConversationDetail, Message, Project } from '@agent-server/protocol'
import { projectGlyph } from '../projects/model'
import { Modal } from '../../app/Modal'

const Markdown = lazy(() => import('react-markdown'))

export function ConversationHeader({ conversation, project, expert, view, changeView, notify }: {
  conversation: Conversation
  project?: Project
  expert?: string
  view: ConversationDetail
  changeView: (state: { pinned?: boolean; archived?: boolean }) => void
  notify: (text: string) => void
}) {
  const [info, setInfo] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const ProjectIcon = projectGlyph(project?.icon)

  useEffect(() => {
    if (!menuOpen) return
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setMenuOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [menuOpen])

  function update(state: { pinned?: boolean; archived?: boolean }) {
    setMenuOpen(false)
    more.current?.focus()
    changeView(state)
  }

  async function share() {
    const messages = view.messages.map((message) => (message.role === 'user' ? '你' : 'Codex') + '\n' + message.text)
    try {
      await navigator.clipboard.writeText([conversation.title, ...messages].join('\n\n'))
      notify('已复制当前会话文本')
    } catch {
      notify('无法访问剪贴板')
    }
  }

  return <header className="thread-header">
    <div className="thread-identity">
      {project ? <ProjectIcon size={19} /> : <span className="thread-mark" aria-hidden />}
      <div>
        <h1 title={conversation.title}>{conversation.title}</h1>
        {project && <p>{project.name}</p>}
      </div>
    </div>
    <div className="thread-actions">
      <div className="thread-more" ref={menu} onKeyDown={(event) => {
        if (event.key === 'Escape' && menuOpen) {
          setMenuOpen(false)
          more.current?.focus()
        }
      }}>
        <button type="button" className="icon-button" aria-label="会话更多操作" title="会话更多操作"
          aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined} ref={more}
          onClick={() => setMenuOpen((value) => !value)}><MoreHorizontal size={20} /></button>
        {menuOpen && <div className="thread-menu" id={menuId}>
          <button type="button" onClick={() => update({ pinned: !conversation.pinned })}>
            {conversation.pinned ? <PinOff size={16} /> : <Pin size={16} />}{conversation.pinned ? '取消置顶' : '置顶'}
          </button>
          <button type="button" onClick={() => update({ archived: !conversation.archived })}>
            {conversation.archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
            {conversation.archived ? '撤销归档' : '归档'}
          </button>
        </div>}
      </div>
      <button className="icon-button" type="button" aria-label="复制会话文本" title="复制会话文本"
        onClick={() => void share()}><Share size={19} /></button>
      <button className="icon-button" type="button" aria-label="会话信息" title="会话信息"
        onClick={() => setInfo(true)}><Info size={19} /></button>
    </div>
    {info && <Modal title="会话信息" close={() => setInfo(false)}>
      <dl className="conversation-info">
        <div><dt>会话</dt><dd>{conversation.title}</dd></div>
        <div><dt>模式</dt><dd>工作</dd></div>
        <div><dt>后端</dt><dd>Codex</dd></div>
        <div><dt>项目</dt><dd>{project?.name || '个人会话'}</dd></div>
        <div><dt>默认专家</dt><dd>{expert || '未指定'}</dd></div>
        <div><dt>状态</dt><dd>{conversation.archived ? '已归档' : '可见'}</dd></div>
      </dl>
    </Modal>}
  </header>
}

interface ScrollPosition { atBottom: boolean; top: number }

export function ConversationFeed({ view, connecting, loadingEarlier, loadEarlier, retry, canRetry, positions, notify, empty, saveReply }: {
  view: ConversationDetail
  connecting: boolean
  loadingEarlier: boolean
  loadEarlier: () => Promise<void>
  retry: (id: string) => void
  canRetry: boolean
  positions: Map<string, ScrollPosition>
  notify: (text: string) => void
  empty?: ReactNode
  saveReply?: (message: Message) => Promise<void>
}) {
  const id = view.conversation.id
  const feed = useRef<HTMLDivElement>(null)
  const [atBottom, setAtBottom] = useState(() => positions.get(id)?.atBottom ?? true)
  const restore = useRef<{ height: number; top: number } | undefined>(undefined)
  const active = view.activeTurn
  const latest = view.turns.at(-1)
  const failureLabels: Record<string, string> = {
    PROVIDER_UNAVAILABLE: 'Codex 暂时无法执行任务',
    EXPERT_UNAVAILABLE: '该专家不可用，请选择其他专家后发送新消息。',
    EXPERT_CAPABILITY_UNAVAILABLE: '专家绑定的技能或插件不可用，请更新绑定后发送新消息。',
  }
  const failureText = latest?.outcome === 'unknown' ? '未能确认上游执行结果'
    : failureLabels[latest?.errorCode ?? ''] ?? '本轮执行失败'
  const lastMessage = view.messages.at(-1)

  useLayoutEffect(() => {
    const element = feed.current
    const saved = positions.get(id)
    if (!element) return
    element.scrollTop = !saved || saved.atBottom ? element.scrollHeight : saved.top
  }, [id, positions])

  useLayoutEffect(() => {
    const element = feed.current
    if (!element) return
    const older = restore.current
    if (older && !loadingEarlier) {
      element.scrollTop = older.top + element.scrollHeight - older.height
      restore.current = undefined
      return
    }
    if (atBottom) element.scrollTop = element.scrollHeight
  }, [atBottom, lastMessage?.text, view.messages.length, active?.status, latest?.status, loadingEarlier])

  function detectBottom() {
    const element = feed.current
    if (!element) return
    const next = element.scrollHeight - element.scrollTop - element.clientHeight < 72
    positions.set(id, { atBottom: next, top: element.scrollTop })
    setAtBottom(next)
  }

  async function showEarlier() {
    const element = feed.current
    if (element) restore.current = { height: element.scrollHeight, top: element.scrollTop }
    try {
      await loadEarlier()
    } catch {
      notify('历史消息加载失败')
    }
  }

  function bottom() {
    feed.current?.scrollTo({ top: feed.current.scrollHeight, behavior: 'instant' })
    setAtBottom(true)
  }

  return <section className="thread-feed-area" aria-label="会话消息">
    <div className="thread-feed" ref={feed} onScroll={detectBottom}>
      <div className="reading-column">
        {!view.messages.length && empty}
        {view.nextCursor && <button className="older-button text-button" type="button"
          onClick={() => void showEarlier()} disabled={loadingEarlier}>{loadingEarlier ? '正在加载…' : '加载更早消息'}</button>}
        {view.messages[0] && <time className="thread-date" dateTime={view.messages[0].createdAt}>
          {new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(view.messages[0].createdAt))}
        </time>}
        {view.messages.map((message) => <MessageItem key={message.id} message={message} notify={notify}
          saveReply={active?.id === message.turnId ? undefined : saveReply} />)}
        {active && <p className="turn-status" role="status">
          <span className="status-dot" />
          {active.status === 'queued' ? '等待执行' : active.status === 'stopping' ? '正在停止…' : 'Codex 正在处理'}
        </p>}
        {!active && latest?.status === 'failed' && <div className="turn-error" role="status">
          <span>{failureText}</span>
          <button className="text-button" type="button" disabled={!canRetry}
            onClick={() => retry(latest.id)}>重试本轮</button>
        </div>}
        {!active && latest?.status === 'stopped' && <p className="turn-status" role="status">已停止生成</p>}
        {connecting && <p className="turn-status" role="status">正在重新连接会话…</p>}
      </div>
    </div>
    {!atBottom && <button className="jump-button icon-button" type="button" onClick={bottom}
      aria-label="回到最新消息" title="回到最新消息"><ArrowDown size={19} /></button>}
  </section>
}

function MessageItem({ message, notify, saveReply }: {
  message: Message; notify: (text: string) => void; saveReply?: (message: Message) => Promise<void>
}) {
  const [copied, setCopied] = useState(false)
  const [saving, setSaving] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(message.text)
      setCopied(true)
    } catch {
      notify('无法访问剪贴板')
    }
  }

  async function save() {
    if (!saveReply || saving) return
    setSaving(true)
    try { await saveReply(message) }
    finally { setSaving(false) }
  }

  return message.role === 'user'
    ? <article className="message user-message" aria-label="你的消息">
      <div className="user-bubble">{message.text}</div>
      {!!message.fileRefs?.length && <div className="message-attachments">已附加 {message.fileRefs.length} 个文件</div>}
    </article>
    : <article className="message assistant-message" aria-label="Codex 回复">
      <div className="answer">
        <Suspense fallback={<p>{message.text}</p>}>
          <Markdown skipHtml disallowedElements={['img']} components={{
            a: ({ href, children }) => href && /^https?:\/\//i.test(href) ?
              <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> : <span>{children}</span>,
          }}>{message.text}</Markdown>
        </Suspense>
      </div>
      {message.text && <button className="icon-button copy-message" type="button" onClick={() => void copy()}
        aria-label={copied ? '已复制回复' : '复制回复'} title={copied ? '已复制回复' : '复制回复'}>
        {copied ? <Check size={16} /> : <Copy size={16} />}
      </button>}
      {message.text && saveReply && <button className="icon-button copy-message" type="button" disabled={saving} onClick={() => void save()}
        aria-label="保存回复到模型存储空间" title="保存回复到模型存储空间">
        <Save size={16} />
      </button>}
    </article>
}
