import { useCallback, useEffect, useRef, useState } from 'react'
import { PanelLeftOpen, Search, X } from 'lucide-react'
import type { Conversation, Home, HomeOptions, Project } from '@agent-server/protocol'
import { api, ApiError, errorText } from '../api/client'
import { Composer } from '../features/chat/Composer'
import { ConversationFeed, ConversationHeader } from '../features/chat/ConversationView'
import { createSubmission, emptyDraft, finalizeSubmission, type Draft, type Submission } from '../features/chat/draft'
import { NewConversation } from '../features/chat/NewConversation'
import { useConversation } from '../features/chat/useConversation'
import { SearchDialog } from '../features/conversations/SearchDialog'
import { Sidebar } from '../features/conversations/Sidebar'
import { conversationUrl, PrimaryRail } from './navigation'

const narrowScreen = '(max-width: 760px)'

function conversationIdFrom(path: string) {
  const id = /^\/c\/([^/?]+)\/?$/.exec(path.split('?')[0] ?? '')?.[1]
  if (!id) return undefined
  try {
    return decodeURIComponent(id)
  } catch {
    return undefined
  }
}

function locationRoute() {
  return window.location.pathname + window.location.search
}

function draftScope(route: string) {
  const id = conversationIdFrom(route)
  if (id) return id
  const project = new URL(route, window.location.origin).searchParams.get('project')
  return project ? 'new:' + project : 'new'
}

function initialDraft(scope: string): Draft {
  return scope.startsWith('new:') ? { ...emptyDraft, projectId: scope.slice(4) } : emptyDraft
}

interface Notification {
  text: string
  action?: () => void
}

export function App() {
  const [route, setRoute] = useState(locationRoute)
  const currentRoute = useRef(route)
  const routeRevision = useRef(0)
  const id = conversationIdFrom(route)
  const scope = draftScope(route)
  const composerInput = useRef<HTMLTextAreaElement>(null)
  const [sidebarOpen, setSidebarOpen] = useState(() => !window.matchMedia(narrowScreen).matches)
  const [searchOpen, setSearchOpen] = useState(false)
  const [home, setHome] = useState<Home>()
  const [homeError, setHomeError] = useState('')
  const [sidebarRevision, setSidebarRevision] = useState(0)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [pending, setPending] = useState<Record<string, Submission | undefined>>({})
  const [sending, setSending] = useState<Record<string, boolean>>({})
  const [submitErrors, setSubmitErrors] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState<Notification>()
  const locks = useRef(new Set<string>())
  const scrollPositions = useRef(new Map<string, { atBottom: boolean; top: number }>())
  const reopen = useRef<HTMLButtonElement>(null)
  const { current, error: conversationError, connecting, loadingEarlier, refresh, loadEarlier } = useConversation(id)
  const draft = drafts[scope] ?? initialDraft(scope)
  const projectId = current?.conversation.projectId ?? draft.projectId
  const { options, loading: optionsLoading, error: optionsError, reload: reloadOptions } = useOptions(projectId)
  const active = current?.activeTurn

  useEffect(() => {
    const onPop = () => {
      currentRoute.current = locationRoute()
      routeRevision.current++
      setRoute(currentRoute.current)
    }
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearchOpen(true)
      }
    }
    window.addEventListener('popstate', onPop)
    window.addEventListener('keydown', onShortcut)
    return () => {
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('keydown', onShortcut)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setHomeError('')
    api.home(signal).then(
      (value) => { if (!signal.aborted) setHome(value) },
      (failure: unknown) => { if (!signal.aborted) setHomeError(errorText(failure, '会话列表加载失败')) },
    )
    return () => controller.abort()
  }, [sidebarRevision])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(undefined), notice.action ? 8500 : 3200)
    return () => clearTimeout(timer)
  }, [notice])

  function navigate(path: string) {
    if (path !== currentRoute.current) {
      window.history.pushState({}, '', path)
      currentRoute.current = path
      routeRevision.current++
      setRoute(path)
    }
    if (window.matchMedia(narrowScreen).matches) setSidebarOpen(false)
  }

  function newProjectChat(project: Project) {
    navigate('/?' + new URLSearchParams({ project: project.id }))
    requestAnimationFrame(() => composerInput.current?.focus())
  }

  function closeSidebar() {
    setSidebarOpen(false)
    requestAnimationFrame(() => reopen.current?.focus())
  }

  function reloadHome() {
    setSidebarRevision((value) => value + 1)
  }

  function updateDraft(key: string, update: (value: Draft) => Draft) {
    setDrafts((previous) => ({ ...previous, [key]: update(previous[key] ?? initialDraft(key)) }))
  }

  function notify(text: string) {
    setNotice({ text })
  }

  async function setView(conversation: Conversation, state: { pinned?: boolean; archived?: boolean }) {
    try {
      const updated = await api.setView(conversation.id, state)
      reloadHome()
      if (conversationIdFrom(currentRoute.current) === conversation.id) refresh()
      if (state.archived) setNotice({ text: '聊天已归档', action: () => {
        setNotice(undefined)
        void setView(updated, { archived: false })
      } })
      if (state.archived === false) notify('已撤销归档')
    } catch (failure) {
      notify(errorText(failure))
    }
  }

  async function submit(retryOf?: string) {
    if (locks.current.has(scope)) return
    const navigationRevision = routeRevision.current
    const existing = pending[scope]
    if (!retryOf && !existing && !draft.text.trim()) return
    const submission = retryOf && !existing ? {
      scope, key: crypto.randomUUID(), draft, newConversation: false as const, body: { retryOfTurnId: retryOf },
    } : existing ?? createSubmission(scope, draft, crypto.randomUUID())

    locks.current.add(scope)
    setSending((previous) => ({ ...previous, [scope]: true }))
    setSubmitErrors((previous) => ({ ...previous, [scope]: '' }))
    try {
      const result = submission.newConversation
        ? await api.create(submission.body, submission.key)
        : await api.turn(scope, submission.body, submission.key)
      setPending((previous) => ({ ...previous, [scope]: undefined }))
      if (!('retryOfTurnId' in submission.body)) {
        updateDraft(scope, (current) => {
          const next = finalizeSubmission(submission, current)
          return next === emptyDraft ? initialDraft(scope) : next
        })
      }
      const stillOnScope = draftScope(currentRoute.current) === scope
      if (submission.newConversation && stillOnScope && navigationRevision === routeRevision.current) {
        navigate(conversationUrl(result.conversationId))
      }
      if (!submission.newConversation && stillOnScope) refresh()
      reloadHome()
    } catch (failure) {
      const unknown = !(failure instanceof ApiError) || failure.status >= 500
      setPending((previous) => ({ ...previous, [scope]: unknown ? submission : undefined }))
      const message = unknown ? '未确认提交结果。请使用原提交继续确认。' : errorText(failure)
      setSubmitErrors((previous) => ({ ...previous, [scope]: message }))
      if (failure instanceof ApiError && failure.code === 'TURN_ACTIVE' && id) refresh()
    } finally {
      locks.current.delete(scope)
      setSending((previous) => ({ ...previous, [scope]: false }))
    }
  }

  async function stop() {
    if (!id || !active || locks.current.has(scope)) return
    locks.current.add(scope)
    setSending((previous) => ({ ...previous, [scope]: true }))
    try {
      await api.stop(id, active.id)
      if (conversationIdFrom(currentRoute.current) === id) refresh()
    } catch (failure) {
      notify(errorText(failure, '停止请求失败，请重试'))
    } finally {
      locks.current.delete(scope)
      setSending((previous) => ({ ...previous, [scope]: false }))
    }
  }

  const composer = <Composer inputRef={composerInput} projectBound={scope.startsWith('new:')} key={scope} draft={draft} change={(update) => updateDraft(scope, update)}
    options={options} optionsLoading={optionsLoading} optionsError={optionsError} reloadOptions={reloadOptions}
    detail={!!id} conversationProject={current?.conversation.projectId} defaultExpert={current?.conversation.defaultExpertId}
    active={active} submitting={!!sending[scope]} pending={!!pending[scope]} error={submitErrors[scope]}
    send={() => void submit()} stop={() => void stop()} />
  const project = home?.projects.find((item) => item.id === projectId)?.name
  const expert = options?.experts.find((item) => item.id === current?.conversation.defaultExpertId)?.name

  return <div className={'workspace' + (sidebarOpen ? ' sidebar-open' : '')}>
    <PrimaryRail onHome={() => navigate('/')} />
    <Sidebar home={home} active={id} newChatActive={scope === 'new'} navigation={navigate} newProjectChat={newProjectChat} search={() => setSearchOpen(true)}
      revision={sidebarRevision} collapse={closeSidebar} changeView={(conversation, state) => void setView(conversation, state)} />
    {sidebarOpen && <button className="mobile-backdrop" type="button" aria-label="关闭二级菜单" onClick={closeSidebar} />}
    <main className="workspace-main">
      {!sidebarOpen && <div className="restore-tools">
        <button type="button" className="icon-button" aria-label="展开二级菜单" title="展开二级菜单"
          aria-expanded="false" onClick={() => setSidebarOpen(true)} ref={reopen}><PanelLeftOpen size={19} /></button>
        <button type="button" className="icon-button" aria-label="搜索聊天" title="搜索聊天"
          onClick={() => setSearchOpen(true)}><Search size={18} /></button>
      </div>}
      {id ? current ? <>
        <ConversationHeader key={id} conversation={current.conversation} project={project} expert={expert} view={current}
          changeView={(state) => void setView(current.conversation, state)} notify={notify} />
        <ConversationFeed key={id} view={current} connecting={connecting} loadingEarlier={loadingEarlier}
          positions={scrollPositions.current} loadEarlier={loadEarlier} notify={notify} retry={(turnId) => void submit(turnId)}
          canRetry={!sending[scope] && !pending[scope] && !!options?.available} />
        <footer className="thread-footer"><div className="reading-width">{composer}</div></footer>
      </> : <div className="workspace-message">
        {conversationError ? <><p role="alert">{conversationError}</p>
          <button className="solid-button" type="button" onClick={refresh}>重新加载</button></> : <p role="status">正在打开会话…</p>}
      </div> : <NewConversation composer={composer}
        suggest={(text) => updateDraft(scope, (current) => ({ ...current, text }))} />}
    </main>
    {homeError && <div className="home-error" role="alert">{homeError} <button className="text-button" type="button"
      onClick={reloadHome}>重试</button></div>}
    {searchOpen && <SearchDialog close={() => setSearchOpen(false)} navigate={navigate} recent={home?.recent ?? []} />}
    {notice && <div className="notice" role="status"><span>{notice.text}</span>
      {notice.action && <button className="text-button" type="button" onClick={notice.action}>撤销</button>}
      <button className="icon-button" type="button" aria-label="关闭提示" onClick={() => setNotice(undefined)}><X size={16} /></button>
    </div>}
  </div>
}

function useOptions(projectId?: string | null) {
  const [request, setRequest] = useState<{ options?: HomeOptions; error: string; projectId?: string | null }>()
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((value) => value + 1), [])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setRequest(undefined)
    api.options(projectId ?? undefined, signal).then(
      (options) => { if (!signal.aborted) setRequest({ options, error: '', projectId }) },
      (failure: unknown) => {
        if (!signal.aborted) setRequest({ error: errorText(failure, '执行选项加载失败'), projectId })
      },
    )
    return () => controller.abort()
  }, [projectId, revision])
  const current = request?.projectId === projectId ? request : undefined
  return { options: current?.options, error: current?.error ?? '', loading: !current, reload }
}
