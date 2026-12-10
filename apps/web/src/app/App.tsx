import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, MessageCircle, Minus, PanelLeftOpen, Search, X } from 'lucide-react'
import type { Conversation, Home, HomeOptions, LibraryItem, Message, Project, ProjectFilePreview, ScheduledTask } from '@agent-server/protocol'
import { api, ApiError, currentSessionRevision, errorText, projectChatReadOnlyMessage } from '../api/client'
import { AdminWorkspace, adminUrl, isAdminRoute } from '../features/admin/AdminWorkspace'
import { AuthBoundary, type RenderAccountMenu } from '../features/auth/AuthBoundary'
import { BusinessDashboardWorkspace } from '../features/business-dashboards/BusinessDashboardWorkspace'
import { businessDashboardRoute, businessDashboardUrl } from '../features/business-dashboards/routes'
import { BusinessSystemQuickList, BusinessSystemsWorkspace, businessSystemsUrl, isBusinessSystemsRoute,
  useBusinessSystemDirectory } from '../features/business-systems'
import { Composer } from '../features/chat/Composer'
import { ConversationFeed, ConversationHeader } from '../features/chat/ConversationView'
import { createSubmission, draftFromLibraryItem, draftFromProjectFile, emptyDraft, finalizeSubmission, type Draft, type Submission } from '../features/chat/draft'
import '../features/chat/library-chat.css'
import { NewConversation } from '../features/chat/NewConversation'
import { libraryReplyInput } from '../features/chat/reply-file'
import { chatUrl, isWorkspaceHome } from '../features/chat/routes'
import { useConversation } from '../features/chat/useConversation'
import { ConversationActionDialog, type ConversationAction } from '../features/conversations/ConversationActionDialog'
import { SearchDialog } from '../features/conversations/SearchDialog'
import { Sidebar } from '../features/conversations/Sidebar'
import { LaboratorySidebar, LaboratoryWorkspace } from '../features/laboratory/LaboratoryWorkspace'
import { laboratoryRoute } from '../features/laboratory/routes'
import { isLibraryRoute, libraryApi, libraryDirectoryUrl, libraryRoute, librarySpaceUrl, LibrarySidebar, LibraryWorkspace, useLibraryDirectory } from '../features/library'
import { CreateProjectDialog, isProjectRoute, projectRoute, projectUrl, ProjectSidebar, ProjectWorkspace, RemoveProjectDialog, useProjects } from '../features/projects'
import { PluginWorkspace } from '../features/plugins/PluginWorkspace'
import { ExpertWorkspace } from '../features/experts/ExpertWorkspace'
import { expertUrl, isExpertRoute } from '../features/experts/model'
import { taskRoute, taskUrl } from '../features/tasks/model'
import { TaskEditor } from '../features/tasks/TaskEditor'
import { TaskSidebar } from '../features/tasks/TaskSidebar'
import { TaskHeader, TaskOverview } from '../features/tasks/TaskWorkspace'
import { useTasks } from '../features/tasks/useTasks'
import { appendQualityPrompt } from '../features/quality-home/model'
import { conversationUrl, PrimaryRail } from './navigation'
import { WorkspaceHome } from './WorkspaceHome'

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
  const spaceId = isLibraryRoute(route) ? libraryRoute(route).spaceId : undefined
  if (spaceId) return `new:library:${spaceId}`
  const project = new URL(route, window.location.origin).searchParams.get('project')
  return project ? 'new:' + project : 'new'
}

function initialDraft(scope: string): Draft {
  if (scope.startsWith('new:library:')) return { ...emptyDraft, librarySpaceId: scope.slice('new:library:'.length) }
  return scope.startsWith('new:') ? { ...emptyDraft, projectId: scope.slice(4) } : emptyDraft
}

interface Notification {
  text: string
  action?: () => void
}

export function App() {
  return <AuthBoundary>{(renderAccountMenu, workspaceKey, canAccessAdmin) =>
    <WorkspaceApp renderAccountMenu={renderAccountMenu} workspaceKey={workspaceKey} canAccessAdmin={canAccessAdmin} />}</AuthBoundary>
}

function WorkspaceApp({ renderAccountMenu, workspaceKey, canAccessAdmin }: {
  renderAccountMenu: RenderAccountMenu; workspaceKey: string; canAccessAdmin: boolean
}) {
  const [route, setRoute] = useState(locationRoute)
  const currentRoute = useRef(route)
  const routeRevision = useRef(0)
  const recentProjectRoute = useRef(projectUrl())
  const recentTaskRoute = useRef(taskUrl())
  const inHome = isWorkspaceHome(route)
  const inPlugins = /^\/plugins\/?$/.test(route.split('?')[0] ?? '')
  const inAdmin = isAdminRoute(route)
  const laboratory = laboratoryRoute(route)
  const inProjects = isProjectRoute(route)
  const inBusinessSystems = isBusinessSystemsRoute(route)
  const dashboards = businessDashboardRoute(route)
  const inExperts = isExpertRoute(route)
  const inLibrary = isLibraryRoute(route)
  const scheduleRoute = taskRoute(route)
  const inTasks = scheduleRoute !== null
  const taskId = scheduleRoute?.taskId
  const tasks = useTasks(inTasks, taskId)
  const taskDetail = tasks.selected?.data
  const id = taskDetail?.task.conversationId ?? conversationIdFrom(route)
  const scope = id ?? draftScope(route)
  useEffect(() => {
    if (!taskId || !taskDetail || taskDetail.task.id === taskId) return
    const queryStart = route.indexOf('?')
    navigate(taskUrl(taskDetail.task.id) + (queryStart < 0 ? '' : route.slice(queryStart)), false, 'replace')
  }, [route, taskDetail, taskId])
  const composerInput = useRef<HTMLTextAreaElement>(null)
  const [sidebarOpen, setSidebarOpen] = useState(() => !window.matchMedia(narrowScreen).matches)
  const [businessSystemsPreviewOpen, setBusinessSystemsPreviewOpen] = useState(false)
  const [businessSystemsFocus, setBusinessSystemsFocus] = useState(0)
  const businessSystemDirectory = useBusinessSystemDirectory(inHome || inBusinessSystems || businessSystemsPreviewOpen, workspaceKey)
  const [searchOpen, setSearchOpen] = useState(false)
  const [conversationAction, setConversationAction] = useState<{ conversation: Conversation; action: ConversationAction }>()
  const [createProjectAt, setCreateProjectAt] = useState<number>()
  const [projectToRemove, setProjectToRemove] = useState<Project>()
  const [taskEditor, setTaskEditor] = useState<{ task?: ScheduledTask; openedAt: number }>()
  const [home, setHome] = useState<Home>()
  const [homeError, setHomeError] = useState('')
  const [sidebarRevision, setSidebarRevision] = useState(0)
  const [pendingProjectPins, setPendingProjectPins] = useState<ReadonlySet<string>>(() => new Set())
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [pending, setPending] = useState<Record<string, Submission | undefined>>({})
  const [sending, setSending] = useState<Record<string, boolean>>({})
  const [submitErrors, setSubmitErrors] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState<Notification>()
  const [minimizedChats, setMinimizedChats] = useState<Record<string, string | null | undefined>>({})
  const minimizedChatsRef = useRef(minimizedChats)
  const [lastLibraryChats, setLastLibraryChats] = useState<Record<string, string>>({})
  const chatFloat = useRef<HTMLButtonElement>(null)
  const locks = useRef(new Set<string>())
  const refreshedModelFailures = useRef<ReadonlySet<string>>(new Set())
  const scrollPositions = useRef(new Map<string, { atBottom: boolean; top: number }>())
  const reopen = useRef<HTMLButtonElement>(null)
  const projectMenu = useRef<HTMLElement>(null)
  const dashboardMenu = useRef<HTMLElement>(null)
  const workspaceMain = useRef<HTMLElement>(null)
  const projectDirectory = useProjects(inProjects)
  const replaceCurrentRoute = useCallback((current: string, path: string) => {
    if (currentRoute.current !== current || current === path) return
    window.history.replaceState(window.history.state, '', path)
    currentRoute.current = path
    setRoute(path)
  }, [])
  const replaceLegacyId = useCallback((reference: string, id: string) => {
    const current = currentRoute.current
    if (conversationIdFrom(current) === reference) replaceCurrentRoute(current, conversationUrl(id) + window.location.search)
  }, [replaceCurrentRoute])
  const { current, error: conversationError, connecting, loadingEarlier, refresh, loadEarlier, setFeedback, updateTitle } = useConversation(id, replaceLegacyId)
  const executionReadOnly = current?.conversation.executionReadOnly === true
  const draft = drafts[scope] ?? initialDraft(scope)
  const projectId = current?.conversation.projectId ?? draft.projectId
  const spaceId = current?.conversation.librarySpaceId ?? draft.librarySpaceId
  const librarySection = inLibrary || !!spaceId
  const inChat = !inHome && !inBusinessSystems && !dashboards && !inPlugins && !inAdmin && !laboratory && !inExperts && !inProjects && !inTasks && !librarySection
  const libraryDirectory = useLibraryDirectory(librarySection)
  const { options, loading: optionsLoading, error: optionsError, reload: reloadOptions } = useOptions(projectId, spaceId, !id)
  const active = current?.activeTurn
  const latestTurn = current?.turns.at(-1)
  const unavailableModelTurnId = !inTasks && latestTurn?.status === 'failed' && latestTurn.errorCode === 'MODEL_UNAVAILABLE'
    ? latestTurn.id : undefined

  useEffect(() => {
    if (!unavailableModelTurnId || refreshedModelFailures.current.has(unavailableModelTurnId)) return
    refreshedModelFailures.current = new Set([...refreshedModelFailures.current, unavailableModelTurnId])
    reloadOptions()
  }, [unavailableModelTurnId, reloadOptions])

  useEffect(() => {
    if (inProjects) recentProjectRoute.current = route
    if (inTasks) recentTaskRoute.current = route
  }, [inProjects, inTasks, route])

  useEffect(() => {
    const onPop = () => {
      currentRoute.current = locationRoute()
      routeRevision.current++
      if (isWorkspaceHome(currentRoute.current)) setSearchOpen(false)
      setBusinessSystemsPreviewOpen(false)
      setCreateProjectAt(undefined)
      setProjectToRemove(undefined)
      setTaskEditor(undefined)
      setRoute(currentRoute.current)
    }
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !isWorkspaceHome(currentRoute.current)) {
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

  function navigate(path: string, keepSidebarOpen = false, historyMode: 'push' | 'replace' = 'push') {
    if (path !== currentRoute.current) {
      if (historyMode === 'replace') window.history.replaceState({}, '', path)
      else window.history.pushState({}, '', path)
      currentRoute.current = path
      routeRevision.current++
      if (isWorkspaceHome(path)) setSearchOpen(false)
      setBusinessSystemsPreviewOpen(false)
      setCreateProjectAt(undefined)
      setProjectToRemove(undefined)
      setTaskEditor(undefined)
      setRoute(path)
    }
    if (!keepSidebarOpen && window.matchMedia(narrowScreen).matches) setSidebarOpen(false)
  }

  function openBusinessSystems(path = businessSystemsUrl()) {
    setBusinessSystemsFocus((revision) => revision + 1)
    navigate(path)
  }

  function openHomeDestination(path: string) {
    if (isBusinessSystemsRoute(path)) openBusinessSystems(path)
    else if (path === businessDashboardUrl()) openBusinessDashboards()
    else navigate(path)
    if (path === chatUrl()) requestAnimationFrame(() => composerInput.current?.focus())
  }

  function startQualityTask(text: string) {
    if (pending.new || locks.current.has('new')) return '请先完成当前聊天的提交，再发起质量分析。'
    const next = appendQualityPrompt(drafts.new?.text ?? '', text)
    if (next === undefined) return '聊天草稿已达字数上限。请删减后再加入这项任务。'
    updateDraft('new', (current) => ({ ...current, text: next }))
    openHomeDestination(chatUrl())
  }

  function newProjectChat(project: Project, file?: ProjectFilePreview) {
    if (file) {
      const key = 'new:' + project.id
      const previous = drafts[key] ?? initialDraft(key)
      const next = draftFromProjectFile(previous, project, file)
      updateDraft(key, () => next)
      const fileAttached = file.kind === 'catalog'
        ? next.fileRefs.some(({ kind, id }) => kind === 'library-version' && id === file.versionId)
        : next.fileRefs.some(({ kind, id }) => kind === 'library' && id === file.id)
      if (file.kind === 'catalog') {
        if (!fileAttached) notify('当前无法加入这份资料。请检查文件权限和附件数量。')
      } else if (!fileAttached && next.text === previous.text) notify('草稿已满。请删减内容后再引用这份资料。')
      else if (!fileAttached) notify('已填入资料摘录。附件已达上限。')
      else if (next.text === previous.text) notify('已添加资料。草稿字数已达上限。')
    }
    navigate(chatUrl(project.id))
    requestAnimationFrame(() => composerInput.current?.focus())
  }

  function startExpertChat(expertId: string) {
    if (pending.new || locks.current.has('new')) {
      notify('请先完成当前聊天的提交，再选择专家。')
    } else {
      updateDraft('new', (current) => ({ ...current, expertId }))
    }
    navigate(chatUrl())
    requestAnimationFrame(() => composerInput.current?.focus())
  }

  function closeSidebar() {
    setSidebarOpen(false)
    requestAnimationFrame(() => reopen.current?.focus())
  }

  function openProjectSidebar() {
    setSidebarOpen(true)
    requestAnimationFrame(() => projectMenu.current?.focus())
  }

  function openDashboardSidebar() {
    setSidebarOpen(true)
    requestAnimationFrame(() => dashboardMenu.current?.focus({ preventScroll: true }))
  }

  function openBusinessDashboards() {
    navigate(businessDashboardUrl(), true)
    openDashboardSidebar()
  }

  function openWorkspacePage(path: string) {
    navigate(path)
    if (window.matchMedia(narrowScreen).matches) {
      requestAnimationFrame(() => workspaceMain.current?.focus({ preventScroll: true }))
    }
  }

  function reloadHome() {
    setSidebarRevision((value) => value + 1)
  }

  function projectsChanged() {
    projectDirectory.directory.reload()
    reloadHome()
  }

  function projectRemoved(id: string) {
    setProjectToRemove((project) => project?.id === id ? undefined : project)
    setHome((previous) => previous && { ...previous, projects: previous.projects.filter((item) => item.id !== id) })
    projectsChanged()
    reloadOptions()
    if (projectRoute(recentProjectRoute.current).id === id) recentProjectRoute.current = projectUrl()
    if (projectRoute(currentRoute.current).id === id) {
      navigate(projectUrl(), true, 'replace')
      openProjectSidebar()
    } else if (currentRoute.current === route && isProjectRoute(route)) {
      requestAnimationFrame(() => projectMenu.current?.focus({ preventScroll: true }))
    }
    notify('项目已移除')
  }

  async function changeProjectPin(id: string, pinned: boolean) {
    if (pendingProjectPins.has(id)) return
    setPendingProjectPins((previous) => new Set([...previous, id]))
    try {
      const updated = await api.pinProject(id, pinned)
      projectDirectory.applyPin(id, updated.pinned)
    } catch (failure) {
      notify(errorText(failure, '置顶状态保存失败，请重试'))
    } finally {
      setPendingProjectPins((previous) => new Set([...previous].filter((projectId) => projectId !== id)))
    }
  }

  function openCreateProject() {
    setCreateProjectAt(routeRevision.current)
  }

  function updateDraft(key: string, update: (value: Draft) => Draft) {
    const editedAt = new Date().toISOString()
    setDrafts((previous) => {
      const current = previous[key] ?? initialDraft(key)
      const next = update(current)
      const changedText = key === 'new' && next.text && next.text !== current.text
      return { ...previous, [key]: changedText ? { ...next, textUpdatedAt: editedAt } : next }
    })
  }

  function notify(text: string) {
    setNotice({ text })
  }

  async function saveLibraryReply(message: Message) {
    const revision = currentSessionRevision()
    const title = current?.conversation.title ?? '会话回复'
    try {
      const source = (await libraryApi.sources()).find(({ kind }) => kind === 'model')
      if (revision !== currentSessionRevision()) return
      if (!source) { notify('模型存储空间当前不可用。'); return }
      const input = libraryReplyInput(source.id, title, message.text)
      if (!input) { notify('仅可保存非空且大小不超过 32 KiB 的回复。'); return }
      await libraryApi.add(input, 'reply-' + message.id)
      if (revision === currentSessionRevision()) notify('已将回复保存到模型存储空间。')
    } catch (failure) {
      if (revision === currentSessionRevision()) notify(errorText(failure, '保存回复失败'))
    }
  }

  function minimizeLibraryChat(target: string, conversation: string | null | undefined) {
    const next = { ...minimizedChatsRef.current, [target]: conversation }
    minimizedChatsRef.current = next
    setMinimizedChats(next)
  }

  function returnToLibrary(target: string, minimize: boolean) {
    if (id) setLastLibraryChats((previous) => ({ ...previous, [target]: id }))
    if (minimize) minimizeLibraryChat(target, id ?? null)
    navigate(librarySpaceUrl(target))
    if (minimize) requestAnimationFrame(() => chatFloat.current?.focus())
  }

  function restoreLibraryChat(target: string) {
    const conversation = minimizedChatsRef.current[target]
    minimizeLibraryChat(target, undefined)
    if (conversation) navigate(conversationUrl(conversation))
    else requestAnimationFrame(() => composerInput.current?.focus())
  }

  function useLibraryItem(item: LibraryItem) {
    if (!item.canUseInChat || !item.versionId) return
    const minimizedChat = spaceId ? minimizedChatsRef.current[spaceId] : undefined
    const key = minimizedChat || (spaceId ? scope : 'new')
    const previous = drafts[key] ?? initialDraft(key)
    const next = draftFromLibraryItem(previous, item)
    if (next === previous && !previous.fileRefs.some(({ kind, id }) => kind === 'library-version' && id === item.versionId)) {
      notify('每条消息最多添加 4 个文件')
      return
    }
    if (next !== previous) updateDraft(key, (current) => draftFromLibraryItem(current, item))
    if (spaceId) {
      if (minimizedChat !== undefined) restoreLibraryChat(spaceId)
    } else navigate(chatUrl())
    requestAnimationFrame(() => composerInput.current?.focus())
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

  function openConversationAction(conversation: Conversation, action: ConversationAction) {
    setConversationAction({ conversation, action })
  }

  function conversationChanged(target: Conversation, updated: Conversation | null) {
    const { id, librarySpaceId } = target
    const updateList = (items: Conversation[]) => items.flatMap((item) => item.id !== id ? [item]
      : updated ? [{ ...item, title: updated.title }] : [])
    setConversationAction(undefined)
    setHome((previous) => previous && {
      ...previous, pinned: updateList(previous.pinned), recent: updateList(previous.recent),
      personal: { ...previous.personal, items: updateList(previous.personal.items) },
    })
    updateTitle(id, updated?.title ?? null)
    reloadHome()
    if (updated) {
      if (conversationIdFrom(currentRoute.current) === id) refresh()
      notify('聊天已重命名')
      return
    }

    if (librarySpaceId) {
      setLastLibraryChats((previous) => Object.fromEntries(Object.entries(previous).filter(([, chat]) => chat !== id)))
      if (minimizedChatsRef.current[librarySpaceId] === id) minimizeLibraryChat(librarySpaceId, undefined)
    }
    setDrafts(({ [id]: _deletedDraft, ...otherDrafts }) => otherDrafts)
    setPending(({ [id]: _deletedPending, ...otherPending }) => otherPending)
    setSubmitErrors(({ [id]: _deletedError, ...otherErrors }) => otherErrors)
    scrollPositions.current.delete(id)
    if (conversationIdFrom(currentRoute.current) === id) {
      navigate(librarySpaceId ? librarySpaceUrl(librarySpaceId) : chatUrl(), false, 'replace')
      requestAnimationFrame(() => composerInput.current?.focus())
    }
    notify('聊天已永久删除')
  }

  async function submit(retryOf?: string) {
    if (executionReadOnly || locks.current.has(scope)) return
    const navigationRevision = routeRevision.current
    const existing = pending[scope]
    if (!retryOf && !existing && !draft.text.trim()) return
    const submission = retryOf && !existing ? {
      scope, key: crypto.randomUUID(), draft, newConversation: false as const, body: { retryOfTurnId: retryOf },
    } : existing ?? createSubmission(scope, draft, crypto.randomUUID(), !inTasks)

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
      const stillOnScope = draftScope(currentRoute.current) === scope || (inTasks && currentRoute.current === route)
      const sentSpace = submission.newConversation ? submission.draft.librarySpaceId : undefined
      const wasMinimized = !!sentSpace && minimizedChatsRef.current[sentSpace] !== undefined
      if (sentSpace) {
        setLastLibraryChats((previous) => ({ ...previous, [sentSpace]: result.conversationId }))
        if (wasMinimized) minimizeLibraryChat(sentSpace, result.conversationId)
      }
      if (submission.newConversation && !wasMinimized && stillOnScope && navigationRevision === routeRevision.current) {
        navigate(conversationUrl(result.conversationId))
      }
      if (!submission.newConversation && stillOnScope) {
        refresh()
        if (inTasks && retryOf) tasks.reload()
      }
      reloadHome()
    } catch (failure) {
      const modelListUnavailable = failure instanceof ApiError && failure.code === 'MODEL_LIST_UNAVAILABLE'
      const unknown = !(failure instanceof ApiError) || (failure.status >= 500 && !modelListUnavailable)
      const needsConfirmation = unknown || (existing && failure instanceof ApiError && failure.code === 'AUTH_CONTEXT_CHANGED')
      setPending((previous) => ({ ...previous, [scope]: needsConfirmation ? submission : undefined }))
      const message = unknown ? '未确认提交结果。请使用原提交继续确认。' : errorText(failure)
      setSubmitErrors((previous) => ({ ...previous, [scope]: message }))
      if (id && failure instanceof ApiError && (failure.code === 'TURN_ACTIVE' || failure.code === 'PROJECT_CHAT_READ_ONLY')) refresh()
      if (modelListUnavailable || (failure instanceof ApiError &&
          (failure.code === 'MODEL_UNAVAILABLE' || failure.code === 'EXPERT_UNAVAILABLE'))) reloadOptions()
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
      if (conversationIdFrom(currentRoute.current) === id || (inTasks && currentRoute.current === route)) refresh()
    } catch (failure) {
      notify(errorText(failure, '停止请求失败，请重试'))
    } finally {
      locks.current.delete(scope)
      setSending((previous) => ({ ...previous, [scope]: false }))
    }
  }

  function tasksChanged() {
    tasks.reload()
    reloadHome()
  }

  function openTaskEditor(task?: ScheduledTask) {
    setTaskEditor({ task, openedAt: routeRevision.current })
  }

  const composer = executionReadOnly ? <div className="composer-note">
    <span role="status">{projectChatReadOnlyMessage}</span>
    {active && <>{' '}<button type="button" className="text-button" disabled={active.status === 'stopping' || !!sending[scope]}
      onClick={() => void stop()}>停止生成</button></>}
  </div> : <Composer inputRef={composerInput} projectBound={scope.startsWith('new:')} key={scope} draft={draft} change={(update) => updateDraft(scope, update)}
    options={options} optionsLoading={optionsLoading} optionsError={optionsError} reloadOptions={reloadOptions}
    detail={!!id} defaultExpert={current?.conversation.defaultExpertId}
    modelSelectionEnabled={!inTasks} conversationModel={current?.conversation.modelId} librarySpaceId={spaceId}
    active={active} submitting={!!sending[scope]} pending={!!pending[scope]} error={submitErrors[scope]}
    send={() => void submit()} stop={() => void stop()} />
  const project = (home?.projects ?? options?.projects)?.find((item) => item.id === projectId)
  const defaultExpertId = current?.conversation.defaultExpertId
  const availableExpertName = options?.experts.find((item) => item.id === defaultExpertId)?.name
  const historicalExpertName = defaultExpertId && !availableExpertName
    ? current?.turns.slice().reverse().find((turn) => turn.expert?.id === defaultExpertId)?.expert?.name
    : undefined
  const unavailableExpertName = historicalExpertName ? historicalExpertName + '（不可用）' : '不可用'
  const expert = availableExpertName ?? (defaultExpertId && options ? unavailableExpertName : historicalExpertName)
  const projectPin = { pending: pendingProjectPins, status: projectDirectory.pinStatus, change: changeProjectPin }
  const lastLibraryChat = spaceId ? lastLibraryChats[spaceId] : undefined
  const spaceChat = spaceId ? (minimizedChats[spaceId] !== undefined && !id
    ? <button type="button" className="library-chat-float" aria-label="恢复聊天" title="恢复聊天"
      ref={chatFloat} onClick={() => restoreLibraryChat(spaceId)}><MessageCircle size={22} /></button>
    : <section className="library-chat-dock" aria-label="资料空间聊天">
      <header className="library-chat-dock-header">
        <span><MessageCircle size={15} />{id ? '空间会话' : '在此资料空间发起聊天'}</span>
        <div>
          {!id && lastLibraryChat && <button type="button" className="text-button"
            onClick={() => navigate(conversationUrl(lastLibraryChat))}>继续上次聊天</button>}
          <button type="button" className="icon-button" aria-label="最小化聊天" title="最小化聊天"
            onClick={() => returnToLibrary(spaceId, true)}><Minus size={17} /></button>
        </div>
      </header>
      {composer}
    </section>) : undefined

  const adminOpen = inAdmin && canAccessAdmin
  const adminHref = canAccessAdmin ? adminUrl() : undefined
  const showSidebar = sidebarOpen && !inHome && !inBusinessSystems && (!inAdmin || adminOpen)
  return <div className={'workspace' + (showSidebar ? ' sidebar-open' : '') + (adminOpen ? ' admin-shell' : '')}>
    <PrimaryRail section={inHome ? 'home' : inBusinessSystems ? 'business-systems' : dashboards ? 'business-dashboards' : inPlugins ? 'plugins' : inAdmin ? 'admin' : laboratory ? 'laboratory' : inExperts ? 'experts' : inProjects ? 'projects' : inTasks ? 'tasks' : librarySection ? 'library' : 'chat'}
      onLibrary={() => navigate(libraryDirectoryUrl())} onPlugins={() => navigate('/plugins')}
      navigate={openWorkspacePage} onHome={() => navigate('/')}
      onChat={() => navigate(chatUrl())}
      onExperts={() => navigate(expertUrl())}
      onBusinessSystems={openBusinessSystems}
      onBusinessDashboards={openBusinessDashboards}
      businessSystemsPreview={{ open: businessSystemsPreviewOpen, setOpen: setBusinessSystemsPreviewOpen,
        render: (searchRef, close) => <BusinessSystemQuickList directory={businessSystemDirectory} searchRef={searchRef}
          navigate={(path) => { close(); openBusinessSystems(path) }} /> }}
      onProjects={() => navigate(recentProjectRoute.current)} onTasks={() => navigate(recentTaskRoute.current)}
      accountButton={renderAccountMenu(adminHref ? () => navigate(adminHref) : undefined)} />
    {inHome ? <main className="workspace-main"><WorkspaceHome navigate={openHomeDestination} startTask={startQualityTask} adminHref={adminHref}
      home={home} homeError={homeError} reloadHome={reloadHome} directory={businessSystemDirectory.data}
      draftText={drafts.new?.text} draftUpdatedAt={drafts.new?.textUpdatedAt} /></main>
      : inBusinessSystems ? <BusinessSystemsWorkspace route={route} directory={businessSystemDirectory} navigate={navigate} focusRevision={businessSystemsFocus}
      replaceRoute={(path) => navigate(path, false, 'replace')} />
      : dashboards ? <BusinessDashboardWorkspace route={route} reportId={dashboards.reportId} navigate={navigate} replaceRoute={replaceCurrentRoute} sidebarOpen={sidebarOpen}
        expand={openDashboardSidebar} collapse={closeSidebar} menuRef={dashboardMenu} reopenRef={reopen}
        backAfterDelete={() => navigate(businessDashboardUrl(), false, 'replace')} />
      : inPlugins ? <PluginWorkspace workspaceKey={workspaceKey} sidebarOpen={sidebarOpen} setSidebarOpen={setSidebarOpen}
        route={route} navigate={navigate} />
      : inAdmin ? <AdminWorkspace route={route} navigate={navigate} allowed={canAccessAdmin}
        sidebarOpen={sidebarOpen} setSidebarOpen={setSidebarOpen} />
      : inExperts ? <ExpertWorkspace route={route} sidebarOpen={sidebarOpen} openSidebar={() => setSidebarOpen(true)}
        closeSidebar={closeSidebar} navigate={navigate} replaceCurrentRoute={replaceCurrentRoute}
        startChat={startExpertChat} optionsChanged={reloadOptions} /> : <>
    {laboratory
      ? <LaboratorySidebar current={laboratory} navigate={openWorkspacePage} collapse={closeSidebar} />
      : inProjects
      ? <ProjectSidebar route={route} {...projectDirectory.directory} navigate={openWorkspacePage} browse={(path) => navigate(path, true)}
        collapse={closeSidebar} create={openCreateProject} remove={setProjectToRemove} menuRef={projectMenu} pin={projectPin} />
      : inTasks ? <TaskSidebar items={tasks.directory?.data} error={tasks.directory?.error} selectedId={taskId}
        navigate={openWorkspacePage} collapse={closeSidebar} create={() => openTaskEditor()} retry={tasks.reload} />
      : librarySection ? <LibrarySidebar route={inLibrary || !spaceId ? route : librarySpaceUrl(spaceId)} directory={libraryDirectory}
        navigate={navigate} collapse={closeSidebar} />
      : <Sidebar home={home} active={id} newChatActive={scope === 'new'} navigation={navigate}
        createProject={openCreateProject} newProjectChat={newProjectChat}
        search={() => setSearchOpen(true)} revision={sidebarRevision} collapse={closeSidebar}
        changeView={(conversation, state) => void setView(conversation, state)} openAction={openConversationAction} />}
    {sidebarOpen && <button className="mobile-backdrop" type="button" aria-label="关闭二级菜单" onClick={closeSidebar} />}
    <main className="workspace-main" ref={workspaceMain} tabIndex={laboratory || inProjects || inTasks ? -1 : undefined}>
      {!sidebarOpen && <div className="restore-tools">
        <button type="button" className="icon-button" aria-label="展开二级菜单" title="展开二级菜单"
          aria-expanded="false" onClick={() => setSidebarOpen(true)} ref={reopen}><PanelLeftOpen size={19} /></button>
        {inChat && <button type="button" className="icon-button" aria-label="搜索聊天" title="搜索聊天"
          onClick={() => setSearchOpen(true)}><Search size={18} /></button>}
      </div>}
      {taskDetail && <TaskHeader key={taskDetail.task.id} detail={taskDetail} turns={current?.turns} active={!!active}
        edit={() => openTaskEditor(taskDetail.task)} changed={tasksChanged} error={tasks.selected?.error} />}
      {laboratory ? <LaboratoryWorkspace page={laboratory.page} /> : inProjects ? <ProjectWorkspace route={route} navigate={navigate} sidebarOpen={sidebarOpen}
        workspaceKey={workspaceKey} directory={projectDirectory.directory} openProject={openWorkspacePage} openSidebar={openProjectSidebar}
        pin={projectPin} revision={sidebarRevision} startChat={newProjectChat} create={openCreateProject} remove={setProjectToRemove} />
        : inLibrary ? <LibraryWorkspace route={route} directory={libraryDirectory} navigate={navigate} replaceRoute={replaceCurrentRoute}
          chat={spaceChat} onChat={useLibraryItem} />
        : inTasks && !taskDetail ? taskId ? <div className="workspace-message">
          {tasks.selected?.error ? <><p role="alert">{tasks.selected.error}</p>
            <button className="solid-button" type="button" onClick={tasks.reload}>重新加载</button></> : <p role="status">正在打开任务…</p>}
        </div> : <TaskOverview items={tasks.directory?.data} error={tasks.directory?.error} navigate={openWorkspacePage}
          create={() => openTaskEditor()} retry={tasks.reload} />
        : id ? current ? <>
        {spaceId && <button type="button" className="library-chat-back text-button" onClick={() => returnToLibrary(spaceId, false)}>
          <ArrowLeft size={16} />返回资料
        </button>}
        {!inTasks && <ConversationHeader key={'header:' + id} conversation={current.conversation} project={project} expert={expert} view={current}
          changeView={(state) => void setView(current.conversation, state)}
          openAction={(action) => openConversationAction(current.conversation, action)} notify={notify} />}
        <ConversationFeed key={id} view={current} connecting={connecting} loadingEarlier={loadingEarlier}
          positions={scrollPositions.current} loadEarlier={loadEarlier} notify={notify} retry={(turnId) => void submit(turnId)}
          canRetry={!sending[scope] && !pending[scope] && !!options?.available} modelSelectionEnabled={!inTasks}
          saveReply={saveLibraryReply} setFeedback={setFeedback}
          empty={inTasks ? <p className="task-feed-empty">运行结果会出现在这个会话中。</p> : undefined} />
        <footer className="thread-footer"><div className="reading-width">{spaceChat ?? composer}</div></footer>
      </> : <div className="workspace-message">
        {conversationError ? <><p role="alert">{conversationError}</p>
          <button className="solid-button" type="button" onClick={refresh}>重新加载</button></> : <p role="status">正在打开会话…</p>}
      </div> : <NewConversation composer={composer}
        suggest={(text) => updateDraft(scope, (current) => ({ ...current, text }))} />}
    </main>
    </>}
    {inChat && homeError && <div className="home-error" role="alert">{homeError} <button className="text-button" type="button"
      onClick={reloadHome}>重试</button></div>}
    {searchOpen && <SearchDialog close={() => setSearchOpen(false)} navigate={navigate} recent={home?.recent ?? []} revision={sidebarRevision} />}
    {conversationAction && <ConversationActionDialog key={`${conversationAction.conversation.id}:${conversationAction.action}`}
      {...conversationAction} close={() => setConversationAction(undefined)}
      saved={(updated) => conversationChanged(conversationAction.conversation, updated)} />}
    {inProjects && projectToRemove && <RemoveProjectDialog key={projectToRemove.id} project={projectToRemove}
      close={() => setProjectToRemove(undefined)} removed={projectRemoved} />}
    {createProjectAt !== undefined && <CreateProjectDialog close={() => setCreateProjectAt(undefined)} created={(created) => {
      projectsChanged()
      reloadOptions()
      if (createProjectAt === routeRevision.current) navigate(projectUrl(created.id))
    }} />}
    {inTasks && taskEditor && <TaskEditor task={taskEditor.task} close={() => setTaskEditor(undefined)} saved={(saved) => {
      tasksChanged()
      if (routeRevision.current !== taskEditor.openedAt) return
      setTaskEditor(undefined)
      if (!taskEditor.task) openWorkspacePage(taskUrl(saved.id))
    }} />}
    {notice && <div className="notice" role="status"><span>{notice.text}</span>
      {notice.action && <button className="text-button" type="button" onClick={notice.action}>撤销</button>}
      <button className="icon-button" type="button" aria-label="关闭提示" onClick={() => setNotice(undefined)}><X size={16} /></button>
    </div>}
  </div>
}

function useOptions(projectId?: string | null, librarySpaceId?: string, forDraft = false) {
  const [request, setRequest] = useState<{ options?: HomeOptions; error: string; projectId?: string | null; librarySpaceId?: string }>()
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((value) => value + 1), [])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setRequest(undefined)
    api.options(projectId ?? undefined, signal, librarySpaceId).catch((failure: unknown) => {
      if (!forDraft || !projectId || signal.aborted || !(failure instanceof ApiError) || failure.code !== 'FORBIDDEN') throw failure
      return api.options(undefined, signal, librarySpaceId)
    }).then(
      (options) => { if (!signal.aborted) setRequest({ options, error: '', projectId, librarySpaceId }) },
      (failure: unknown) => {
        if (!signal.aborted) setRequest({ error: errorText(failure, '执行选项加载失败'), projectId, librarySpaceId })
      },
    )
    return () => controller.abort()
  }, [projectId, librarySpaceId, forDraft, revision])
  const current = request?.projectId === projectId && request?.librarySpaceId === librarySpaceId ? request : undefined
  return { options: current?.options, error: current?.error ?? '', loading: !current, reload }
}
