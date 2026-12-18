import { Fragment, lazy, memo, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Archive, ArchiveRestore, ArrowDown, Check, Copy, Info, MoreHorizontal, Pencil, Pin, PinOff, Save, Share, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react'
import type { Conversation, ConversationDetail, Message, Project, Turn, TurnFeedback } from '@agent-server/protocol'
import { projectGlyph, projectLabel } from '../projects/model'
import { Modal } from '../../app/Modal'
import { errorText, explicitSkillUnavailableMessage, projectChatReadOnlyMessage } from '../../api/client'
import type { ConversationAction } from '../conversations/ConversationActionDialog'

const Markdown = lazy(() => import('react-markdown'))

export function ConversationHeader({ conversation, project, expert, view, changeView, openAction, notify }: {
  conversation: Conversation
  project?: Project
  expert?: string
  view: ConversationDetail
  changeView: (state: { pinned?: boolean; archived?: boolean }) => void
  openAction: (action: ConversationAction) => void
  notify: (text: string) => void
}) {
  const [info, setInfo] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const ProjectIcon = projectGlyph(project?.icon)
  const projectName = projectLabel(conversation.projectName, conversation.projectKind)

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

  function open(action: ConversationAction) {
    setMenuOpen(false)
    more.current?.focus()
    openAction(action)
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
        <p title={projectName}>{projectName}</p>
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
          <button type="button" onClick={() => open('rename')}><Pencil size={16} />重命名</button>
          <button type="button" className="chat-danger" onClick={() => open('delete')}><Trash2 size={16} />永久删除</button>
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
        <div><dt>项目</dt><dd>{projectName}</dd></div>
        <div><dt>默认专家</dt><dd>{expert || '未指定'}</dd></div>
        <div><dt>状态</dt><dd>{conversation.archived ? '已归档' : '可见'}</dd></div>
      </dl>
    </Modal>}
  </header>
}

interface ScrollPosition { atBottom: boolean; top: number }

export function ConversationFeed({ view, connecting, loadingEarlier, loadEarlier, retry, canRetry, modelSelectionEnabled, positions, notify, empty, saveReply, setFeedback }: {
  view: ConversationDetail
  connecting: boolean
  loadingEarlier: boolean
  loadEarlier: () => Promise<void>
  retry: (id: string) => void
  canRetry: boolean
  modelSelectionEnabled: boolean
  positions: Map<string, ScrollPosition>
  notify: (text: string) => void
  empty?: ReactNode
  saveReply?: (message: Message) => Promise<void>
  setFeedback: (turnId: string, feedback: TurnFeedback | null) => Promise<void>
}) {
  const id = view.conversation.id
  const feed = useRef<HTMLDivElement>(null)
  const [atBottom, setAtBottom] = useState(() => positions.get(id)?.atBottom ?? true)
  const restore = useRef<{ height: number; top: number } | undefined>(undefined)
  const active = view.activeTurn
  const latest = view.turns.at(-1)
  const turnsById = new Map(view.turns.map((turn) => [turn.id, turn]))
  const replies = new Set(view.messages.map(message => message.turnId))
  const withoutReply = new Map<string, Turn[]>()
  for (const turn of view.turns) {
    if ((!turn.skillNotices?.length && !turn.pluginNotice) || replies.has(turn.id)) continue
    const list = withoutReply.get(turn.userMessageId) ?? []
    withoutReply.set(turn.userMessageId, [...list, turn])
  }
  const modelUnavailable = latest?.errorCode === 'MODEL_UNAVAILABLE'
  const failureLabels: Record<string, string> = {
    PROVIDER_UNAVAILABLE: 'Codex 暂时无法执行任务',
    SKILL_EXPLICIT_UNAVAILABLE: explicitSkillUnavailableMessage,
    SKILL_PREPARATION_FAILED: '项目技能安装或加载失败，请检查技能来源和同名目录后重试。',
    SKILL_SELECTION_CHANGED: '技能配置已变化，请重试本轮。',
    PROVIDER_THREAD_SCOPE_MISMATCH: '此会话的工作目录与原线程不一致。请新建聊天继续。',
    PROJECT_CHAT_READ_ONLY: projectChatReadOnlyMessage,
    MODEL_UNAVAILABLE: modelSelectionEnabled ? '本轮模型已不可用，请更换模型后重新发送消息。' : '本轮模型已不可用。',
    EXPERT_UNAVAILABLE: '该专家已停用或当前不可用，请换用其他专家或本轮不使用专家。',
    EXPERT_CAPABILITY_UNAVAILABLE: '专家绑定的技能或插件不可用，请更新绑定后发送新消息。',
    EXPERT_PLUGIN_INSTALLATION_UNAVAILABLE: '专家绑定的插件不可用，请确认已安装该插件后重新发送消息。',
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
  }, [atBottom, lastMessage?.text, view.messages.length, active?.status, latest?.status, latest?.skillNotices, latest?.pluginNotice, loadingEarlier])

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
        {view.messages.map(message => {
          const turn = message.turnId ? turnsById.get(message.turnId) : undefined
          return <Fragment key={message.id}>
            {turn && <TurnNotices turn={turn} />}
            <MessageItem message={message} notify={notify} setFeedback={setFeedback} turn={turn}
              saveReply={active?.id === message.turnId ? undefined : saveReply} />
            {withoutReply.get(message.id)?.map(attempt => <TurnNotices key={attempt.id} turn={attempt} />)}
          </Fragment>
        })}
        {active && <p className="turn-status" role="status">
          <span className="status-dot" />
          {active.status === 'queued' ? '等待执行' : active.status === 'stopping' ? '正在停止…' : 'Codex 正在处理'}
        </p>}
        {!active && latest?.status === 'failed' && <div className="turn-error" role="status">
          <span>{failureText}</span>
          {!modelUnavailable && !view.conversation.executionReadOnly && <button className="text-button" type="button" disabled={!canRetry}
            onClick={() => retry(latest.id)}>重试本轮</button>}
        </div>}
        {!active && latest?.status === 'stopped' && <p className="turn-status" role="status">已停止生成</p>}
        {connecting && <p className="turn-status" role="status">正在重新连接会话…</p>}
      </div>
    </div>
    {!atBottom && <button className="jump-button icon-button" type="button" onClick={bottom}
      aria-label="回到最新消息" title="回到最新消息"><ArrowDown size={19} /></button>}
  </section>
}

const skillReasons = {
  source: '无法读取技能来源。',
  install: '技能安装失败。',
  discovery: 'Codex 未发现该技能。',
  format: '技能文件未通过校验。',
  conflict: '存在同名技能或目录。',
}

const TurnNotices = memo(function TurnNotices({ turn }: { turn: Turn }) {
  if (!turn.pluginNotice && !turn.skillNotices?.length) return null
  return <div className="skill-notices" role="status">
    {turn.pluginNotice && <p className={'skill-notice ' + turn.pluginNotice.state}>
      {turn.pluginNotice.state === 'recovered' ? '插件仓库核验已恢复。' : '插件仓库核验失败，可继续聊天。'}
    </p>}
    <SkillNotices turn={turn} />
  </div>
})

function SkillNotices({ turn }: { turn: Turn }) {
  const [expanded, setExpanded] = useState(false)
  if (!turn.skillNotices?.length) return null
  const latest = [...new Map(turn.skillNotices.map(item => [item.skillCode, item])).values()]
  const unavailable = latest.filter(item => item.state === 'unavailable').length
  const recovered = latest.length - unavailable
  const summary = [unavailable && `${unavailable} 个技能暂时不可用`, recovered && `${recovered} 个技能已恢复`]
    .filter(Boolean).join('，')
  const explicit = turn.errorCode === 'SKILL_EXPLICIT_UNAVAILABLE'
  const list = () => latest.map(({ skillCode, version, state, reason }) =>
      <p key={skillCode} className={'skill-notice ' + state}>
        技能 <bdi>${skillCode}</bdi>（v{version}）{state === 'recovered' ? '已恢复。' : explicit ? '暂时不可用。' : '暂时不可用，本轮已跳过。'}
        {state === 'unavailable' && reason && skillReasons[reason]}
      </p>)
  return latest.length <= 3 ? list() : <details onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{summary}</summary>
    {expanded && list()}
  </details>
}

function MessageItem({ message, turn, notify, saveReply, setFeedback }: {
  message: Message
  turn?: Turn
  notify: (text: string) => void
  saveReply?: (message: Message) => Promise<void>
  setFeedback: (turnId: string, feedback: TurnFeedback | null) => Promise<void>
}) {
  const [copied, setCopied] = useState(false)
  const [saving, setSaving] = useState(false)
  const ended = turn?.status === 'completed' || turn?.status === 'stopped' || turn?.status === 'failed'
  const showReplyActions = ended && !!message.text.trim()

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
      {(showReplyActions || message.text && saveReply) && <div className="reply-actions" role="group" aria-label="回复操作">
        {showReplyActions && <button className="icon-button reply-action" type="button" onClick={() => void copy()}
          aria-label={copied ? '已复制回复' : '复制回复'} title={copied ? '已复制回复' : '复制回复'}>
          {copied ? <Check size={16} /> : <Copy size={16} />}
        </button>}
        {showReplyActions && turn && <ReplyFeedback value={turn.feedback} notify={notify}
          setValue={(value) => setFeedback(turn.id, value)} />}
        {message.text && saveReply && <button className="icon-button reply-action" type="button" disabled={saving} onClick={() => void save()}
          aria-label="保存回复到模型存储空间" title="保存回复到模型存储空间">
          <Save size={16} />
        </button>}
      </div>}
    </article>
}

const replyFeedbackOptions = [
  { value: 'helpful', label: '有帮助', Icon: ThumbsUp },
  { value: 'unhelpful', label: '没帮助', Icon: ThumbsDown },
] as const

function ReplyFeedback({ value, setValue, notify }: {
  value?: TurnFeedback | null
  setValue: (feedback: TurnFeedback | null) => Promise<void>
  notify: (text: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const region = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const optionsId = useId()
  const selected = replyFeedbackOptions.find((option) => option.value === value)

  useEffect(() => {
    if (!open) return
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !region.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  function close() {
    setOpen(false)
    if (region.current?.contains(document.activeElement)) trigger.current?.focus()
  }

  async function choose(next: TurnFeedback) {
    if (saving) return
    setSaving(true)
    try {
      await setValue(value === next ? null : next)
      close()
    } catch (error) {
      notify(errorText(error, '反馈保存失败，请重试'))
    } finally {
      setSaving(false)
    }
  }

  return <div className="reply-feedback" ref={region} onKeyDown={(event) => {
    if (event.key === 'Escape' && open) {
      event.stopPropagation()
      close()
    }
  }}>
    <button ref={trigger} className="icon-button reply-action" type="button" aria-label="回复反馈"
      title={selected ? '回复反馈 · ' + selected.label : '回复反馈'} aria-description={selected?.label}
      aria-expanded={open} aria-controls={open ? optionsId : undefined} data-feedback={value ?? undefined}
      onClick={() => setOpen((previous) => !previous)}>
      {selected ? <selected.Icon size={16} /> : <><ThumbsUp size={12} /><ThumbsDown size={11} /></>}
    </button>
    {open && <div className="reply-feedback-options" id={optionsId} role="group" aria-label="回复反馈选项">
      {replyFeedbackOptions.map(({ value: choice, label, Icon }) => <button key={choice} type="button"
        aria-pressed={choice === value} aria-disabled={saving} onClick={() => void choose(choice)}>
        <Icon size={15} />{label}
      </button>)}
    </div>}
  </div>
}
