import {
  attachmentSchema,
  conversationDetailSchema,
  conversationMessagesPageSchema,
  conversationSchema,
  errorSchema,
  homeOptionsSchema,
  homeSchema,
  libraryFileSchema,
  libraryItemsSchema,
  pageSchema,
  projectDetailSchema,
  projectFileSchema,
  projectFilePreviewSchema,
  projectFilesSchema,
  projectIdSchema,
  projectsSchema,
  projectSummarySchema,
  submissionSchema,
  turnFeedbackUpdateSchema,
  turnSchema,
  type ContinueInput,
  type CreateProjectInput,
  type ErrorResponse,
  type NewConversationInput,
  type TurnFeedback,
} from '@agent-server/protocol'

export const apiRoot = '/api/v1'
export const authenticationRequiredEvent = 'agent-authentication-required'
export const projectChatReadOnlyMessage = '此会话仅供查阅。请新建聊天继续。'

const sessionContextHeader = 'X-Agent-Session-Context'
const authenticatedActions = new Set(['/auth/profile', '/auth/logout', '/auth/sso/link', '/auth/sso/unlink'])
let sessionRevision = 0
let sessionContext: string | null = null

export function advanceSessionRevision() {
  sessionRevision++
}

export function currentSessionRevision() {
  return sessionRevision
}

export function setSessionContext(context: string | null) {
  if (context === sessionContext) return
  sessionContext = context
  advanceSessionRevision()
}

export function sessionHeaders(initial?: HeadersInit) {
  const headers = new Headers(initial)
  if (sessionContext) headers.set(sessionContextHeader, sessionContext)
  return headers
}

export function watchAuthentication(signal?: AbortSignal | null) {
  const revision = sessionRevision
  return (error: ApiError) => {
    const lostAccess = error.status === 401
    const contextChanged = error.status === 409 && error.code === 'AUTH_CONTEXT_CHANGED'
    if ((lostAccess || contextChanged) && revision === sessionRevision && !signal?.aborted && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(authenticationRequiredEvent, { detail: { contextChanged } }))
    }
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly activeTurnId?: string,
    readonly details?: ErrorResponse['details'],
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

type Parser<T> = { parse(input: unknown): T }

export async function readError(response: Response) {
  const body: unknown = await response.json().catch(() => null)
  if (typeof body === 'object' && body !== null && 'error' in body) {
    const result = errorSchema.safeParse(body.error)
    if (result.success) {
      const { code, message, activeTurnId, details } = result.data
      return new ApiError(response.status, code, message, activeTurnId, details)
    }
  }
  return new ApiError(response.status, 'REQUEST_FAILED', '请求失败，请稍后重试')
}

export async function request<T>(path: string, schema: Parser<T>, init?: RequestInit, readHeaders?: (headers: Headers) => void): Promise<T> {
  const business = !path.startsWith('/auth/')
  const boundToSession = business || authenticatedActions.has(path) || /^\/auth\/sso\/[a-zA-Z0-9_-]+\/link$/.test(path)
  const checkAuthentication = boundToSession ? watchAuthentication(init?.signal) : undefined
  const response = await fetch(apiRoot + path, {
    credentials: 'same-origin',
    ...init,
    headers: boundToSession ? sessionHeaders(init?.headers) : init?.headers,
  })
  if (!response.ok) {
    const error = await readError(response)
    if (business || error.code === 'AUTH_REQUIRED' || error.code === 'AUTH_CONTEXT_CHANGED') checkAuthentication?.(error)
    throw error
  }
  const body: unknown = await response.json()
  if (typeof body !== 'object' || body === null || !('success' in body) || !body.success || !('data' in body)) {
    throw new ApiError(502, 'INVALID_RESPONSE', '服务返回的数据无法读取')
  }
  const result = schema.parse(body.data)
  readHeaders?.(response.headers)
  return result
}

export function write(body: object, method = 'POST', key?: string): RequestInit {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (key) headers.set('Idempotency-Key', key)
  return { method, headers, body: JSON.stringify(body) }
}

const conversationPath = (id: string) => '/conversations/' + encodeURIComponent(id)
const deletedConversationSchema = conversationSchema.pick({ id: true })
const projectPath = (id: string) => '/projects/' + encodeURIComponent(id)

export type CreateInput = NewConversationInput
export type TurnInput = ContinueInput

export const api = {
  home: (signal?: AbortSignal) => request('/home', homeSchema, { signal }),
  projects: (signal?: AbortSignal) => request('/projects', projectsSchema, { signal }),
  project: (id: string, signal?: AbortSignal) => request(projectPath(id), projectDetailSchema, { signal }),
  removeProject: (id: string) => request(projectPath(id), projectIdSchema, { method: 'DELETE' }),
  createProject: (input: CreateProjectInput, key: string) =>
    request('/projects', projectSummarySchema, write(input, 'POST', key)),
  pinProject: (id: string, pinned: boolean) =>
    request(projectPath(id) + '/pin', projectSummarySchema, write({ pinned }, 'PATCH')),
  projectFiles: (id: string, signal?: AbortSignal) =>
    request(projectPath(id) + '/files', projectFilesSchema, { signal }),
  linkProjectFile: (id: string, fileId: string) =>
    request(projectPath(id) + '/files', projectFileSchema, write({ fileId })),
  projectFile: (id: string, fileId: string, signal?: AbortSignal) =>
    request(projectPath(id) + '/files/' + encodeURIComponent(fileId), projectFilePreviewSchema, { signal }),
  options: (projectId: string | undefined, signal?: AbortSignal, librarySpaceId?: string) => request(
    '/home/options?' + new URLSearchParams({
      providerId: 'codex', ...(projectId ? { projectId } : {}), ...(librarySpaceId ? { librarySpaceId } : {}),
    }),
    homeOptionsSchema,
    { signal },
  ),
  conversations: (view: 'recent' | 'personal' | 'pinned' | 'project', id?: string, cursor?: string, signal?: AbortSignal) =>
    request('/conversations?' + new URLSearchParams({
      view, limit: view === 'project' || view === 'personal' ? '5' : '20', ...(id ? { projectId: id } : {}), ...(cursor ? { cursor } : {}),
    }), pageSchema(conversationSchema), { signal }),
  search: (q: string, cursor?: string, signal?: AbortSignal) =>
    request('/conversations/search?' + new URLSearchParams({ q, ...(cursor ? { cursor } : {}) }),
      pageSchema(conversationSchema), { signal }),
  library: (q: string, cursor?: string, signal?: AbortSignal) =>
    request('/library/files?' + new URLSearchParams({ q, ...(cursor ? { cursor } : {}) }),
      pageSchema(libraryFileSchema), { signal }),
  libraryVersions: async (spaceId: string, q: string, cursor?: string, signal?: AbortSignal) => {
    const page = await request('/library/files?' + new URLSearchParams({
      view: 'all', spaceId, q, ...(cursor ? { cursor } : {}),
    }), libraryItemsSchema, { signal })
    return {
      items: page.items.flatMap((item) => item.canUseInChat && item.versionId
        ? [{ id: item.versionId, name: item.name }] : []),
      nextCursor: page.nextCursor,
    }
  },
  upload: (name: string, contentBase64: string) =>
    request('/attachments', attachmentSchema, write({ name, contentBase64 })),
  detail: (id: string, signal?: AbortSignal) => request(conversationPath(id), conversationDetailSchema, { signal }),
  renameConversation: (id: string, title: string) => request(conversationPath(id), conversationSchema, write({ title }, 'PATCH')),
  deleteConversation: (id: string) => request(conversationPath(id), deletedConversationSchema, { method: 'DELETE' }),
  messages: (id: string, before: string, signal?: AbortSignal) => request(
    conversationPath(id) + '/messages?' + new URLSearchParams({ before }), conversationMessagesPageSchema, { signal },
  ),
  create: (input: CreateInput, key: string) => request('/conversations', submissionSchema, write(input, 'POST', key)),
  turn: (id: string, input: TurnInput, key: string) =>
    request(conversationPath(id) + '/turns', submissionSchema, write(input, 'POST', key)),
  stop: (id: string, turnId: string) =>
    request(conversationPath(id) + '/turns/' + encodeURIComponent(turnId) + '/stop', turnSchema, write({})),
  setTurnFeedback: (id: string, turnId: string, feedback: TurnFeedback | null) => request(
    conversationPath(id) + '/turns/' + encodeURIComponent(turnId) + '/feedback', turnFeedbackUpdateSchema, write({ feedback }, 'PATCH'),
  ),
  setView: (id: string, state: { pinned?: boolean; archived?: boolean }) =>
    request(conversationPath(id) + '/view-state', conversationSchema, write(state, 'PATCH')),
}

export const explicitSkillUnavailableMessage = '你点名的技能暂时不可用，本轮未执行。请稍后重试，或移除技能点名后重新发送。'

export function errorText(error: unknown, fallback = '操作失败，请重试'): string {
  if (error instanceof ApiError) {
    const labels: Record<string, string> = {
      DICTIONARY_VALUE_IN_USE: '已有工作目录使用该字典编码。请先修改或删除引用它的工作目录记录。',
      WORK_DIRECTORY_TYPE_INVALID: '请选择 sys_server_dir_type 字典中已启用的目录类型。',
      FORBIDDEN: '你无权访问这项内容',
      NOT_FOUND: '没有找到这项内容',
      PROJECT_CHAT_READ_ONLY: projectChatReadOnlyMessage,
      PROVIDER_UNAVAILABLE: 'Codex 暂时无法执行任务',
      SKILL_EXPLICIT_UNAVAILABLE: explicitSkillUnavailableMessage,
      SKILL_PREPARATION_FAILED: '项目技能安装或加载失败，请检查技能来源和同名目录后重试。',
      SKILL_SELECTION_CHANGED: '技能配置已变化，请重试本轮。',
      ATTACHMENT_NOT_READY: '附件还未就绪',
      TURN_ACTIVE: '此会话还有一轮任务正在执行',
      IDEMPOTENCY_CONFLICT: '提交记录已发生变化，请重新发送',
      AUTH_CONTEXT_CHANGED: '登录会话已在其他标签页变化，请确认当前账号后重试',
    }
    return labels[error.code] ?? error.message
  }
  return fallback
}
