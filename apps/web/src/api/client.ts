import {
  attachmentSchema,
  conversationDetailSchema,
  conversationSchema,
  errorSchema,
  homeOptionsSchema,
  homeSchema,
  libraryFileSchema,
  messageSchema,
  pageSchema,
  submissionSchema,
  turnSchema,
  type ContinueInput,
  type NewConversationInput,
} from '@agent-server/protocol'

export const apiRoot = '/api/v1'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly activeTurnId?: string,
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
      const { code, message, activeTurnId } = result.data
      return new ApiError(response.status, code, message, activeTurnId)
    }
  }
  return new ApiError(response.status, 'REQUEST_FAILED', '请求失败，请稍后重试')
}

async function request<T>(path: string, schema: Parser<T>, init?: RequestInit): Promise<T> {
  const response = await fetch(apiRoot + path, { credentials: 'same-origin', ...init })
  if (!response.ok) throw await readError(response)
  const body: unknown = await response.json()
  if (typeof body !== 'object' || body === null || !('success' in body) || !body.success || !('data' in body)) {
    throw new ApiError(502, 'INVALID_RESPONSE', '服务返回的数据无法读取')
  }
  return schema.parse(body.data)
}

function write(body: object, method = 'POST', key?: string): RequestInit {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (key) headers.set('Idempotency-Key', key)
  return { method, headers, body: JSON.stringify(body) }
}

const conversationPath = (id: string) => '/conversations/' + encodeURIComponent(id)

export type CreateInput = NewConversationInput
export type TurnInput = ContinueInput

export const api = {
  home: (signal?: AbortSignal) => request('/home', homeSchema, { signal }),
  options: (projectId: string | undefined, signal?: AbortSignal) => request(
    '/home/options?' + new URLSearchParams({ providerId: 'codex', ...(projectId ? { projectId } : {}) }),
    homeOptionsSchema,
    { signal },
  ),
  conversations: (view: 'recent' | 'pinned' | 'project', id?: string, cursor?: string, signal?: AbortSignal) =>
    request('/conversations?' + new URLSearchParams({
      view, limit: view === 'project' ? '5' : '20', ...(id ? { projectId: id } : {}), ...(cursor ? { cursor } : {}),
    }), pageSchema(conversationSchema), { signal }),
  search: (q: string, cursor?: string, signal?: AbortSignal) =>
    request('/conversations/search?' + new URLSearchParams({ q, ...(cursor ? { cursor } : {}) }),
      pageSchema(conversationSchema), { signal }),
  library: (q: string, cursor?: string, signal?: AbortSignal) =>
    request('/library/files?' + new URLSearchParams({ q, ...(cursor ? { cursor } : {}) }),
      pageSchema(libraryFileSchema), { signal }),
  upload: (name: string, contentBase64: string) =>
    request('/attachments', attachmentSchema, write({ name, contentBase64 })),
  detail: (id: string, signal?: AbortSignal) => request(conversationPath(id), conversationDetailSchema, { signal }),
  messages: (id: string, before: string, signal?: AbortSignal) => request(
    conversationPath(id) + '/messages?' + new URLSearchParams({ before }), pageSchema(messageSchema), { signal },
  ),
  create: (input: CreateInput, key: string) => request('/conversations', submissionSchema, write(input, 'POST', key)),
  turn: (id: string, input: TurnInput, key: string) =>
    request(conversationPath(id) + '/turns', submissionSchema, write(input, 'POST', key)),
  stop: (id: string, turnId: string) =>
    request(conversationPath(id) + '/turns/' + encodeURIComponent(turnId) + '/stop', turnSchema, write({})),
  setView: (id: string, state: { pinned?: boolean; archived?: boolean }) =>
    request(conversationPath(id) + '/view-state', conversationSchema, write(state, 'PATCH')),
}

export function errorText(error: unknown, fallback = '操作失败，请重试'): string {
  if (error instanceof ApiError) {
    const labels: Record<string, string> = {
      FORBIDDEN: '你无权访问这项内容',
      NOT_FOUND: '没有找到这项内容',
      PROVIDER_UNAVAILABLE: 'Codex 暂时无法执行任务',
      ATTACHMENT_NOT_READY: '附件还未就绪',
      TURN_ACTIVE: '此会话还有一轮任务正在执行',
      IDEMPOTENCY_CONFLICT: '提交记录已发生变化，请重新发送',
    }
    return labels[error.code] ?? error.message
  }
  return fallback
}
