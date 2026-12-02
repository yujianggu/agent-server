import { apiRoot, ApiError, request, write } from '../../api/client'
import type { LoginToken } from './routes'

export type SessionUser = { id: string; displayName: string }
export type SessionWorkspace = { id: string; name: string }
export type SessionInfo = {
  mode: 'development' | 'managed'
  user: SessionUser | null
  workspaces: SessionWorkspace[]
  workspaceId: string | null
  context: string | null
  ssoAvailable: boolean
  canLinkSso: boolean
}

function invalidResponse(): never {
  throw new ApiError(502, 'INVALID_RESPONSE', '服务返回的数据无法读取')
}

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalidResponse()
  return input as Record<string, unknown>
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : invalidResponse()
}

function userFrom(input: unknown): SessionUser | null {
  if (input === null) return null
  const user = record(input)
  return { id: string(user.id), displayName: string(user.displayName) }
}

function workspaceFrom(input: unknown): SessionWorkspace {
  const workspace = record(input)
  const id = string(workspace.id)
  return { id, name: typeof workspace.name === 'string' && workspace.name ? workspace.name : id }
}

const sessionSchema = {
  parse(input: unknown): SessionInfo {
    const session = record(input)
    if (session.mode !== 'development' && session.mode !== 'managed') return invalidResponse()
    if (!Array.isArray(session.workspaces) || typeof session.ssoAvailable !== 'boolean') return invalidResponse()
    return {
      mode: session.mode,
      user: userFrom(session.user),
      workspaces: session.workspaces.map(workspaceFrom),
      workspaceId: session.workspaceId === null ? null : string(session.workspaceId),
      context: typeof session.context === 'string' ? session.context : null,
      ssoAvailable: session.ssoAvailable,
      canLinkSso: session.canLinkSso === true,
    }
  },
}

const acknowledgement = { parse: (input: unknown) => { record(input) } }

export const sessionApi = {
  get: (signal: AbortSignal) => request('/auth/session', sessionSchema, { signal, cache: 'no-store' }),
  login: (email: string, password: string) => request('/auth/login', acknowledgement, write({ email, password })),
  logout: () => request('/auth/logout', acknowledgement, write({})),
  selectWorkspace: (workspaceId: string) => request('/auth/workspace', acknowledgement, write({ workspaceId })),
  changePassword: (token: LoginToken, password: string) => request(
    token.mode === 'invite' ? '/auth/invitations/accept' : '/auth/password/reset',
    acknowledgement,
    write({ token: token.value, password }),
  ),
  startSso: (returnTo: string) => apiRoot + '/auth/sso/start?' + new URLSearchParams({ returnTo }),
  bindSso: (password: string) => request('/auth/sso/link', {
    parse: (input) => string(record(input).authorizationUrl),
  }, write({ password })),
}
