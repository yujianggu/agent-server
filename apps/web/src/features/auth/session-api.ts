import { apiRoot, ApiError, request, write } from '../../api/client'
import type { LoginToken } from './routes'

export const legacySsoProviderCode = 'default'

export type AccountProfile = { displayName: string; avatarKey: string | null }
export type SessionUser = AccountProfile & { id: string; username?: string; platformRole?: 'member' | 'admin' }
export type SessionWorkspace = { id: string; name: string }
export type SsoProvider = { providerCode: string; displayName: string }
export type ExternalIdentity = SsoProvider & { id: string; subject: string }

export type SessionInfo = {
  mode: 'development' | 'managed'
  user: SessionUser | null
  workspaces: SessionWorkspace[]
  workspaceId: string | null
  context: string | null
  ssoProviders: SsoProvider[]
  externalIdentities: ExternalIdentity[]
  canUnlinkSso: boolean
  canLinkSso: boolean
  canAccessAdmin: boolean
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
  const platformRole = user.platformRole
  if (platformRole !== undefined && platformRole !== 'admin' && platformRole !== 'member') return invalidResponse()
  return {
    id: string(user.id), displayName: string(user.displayName),
    avatarKey: user.avatarKey == null ? null : string(user.avatarKey),
    username: user.username === undefined ? undefined : string(user.username), platformRole,
  }
}

function workspaceFrom(input: unknown): SessionWorkspace {
  const workspace = record(input)
  const id = string(workspace.id)
  return { id, name: typeof workspace.name === 'string' && workspace.name ? workspace.name : id }
}

function providerFrom(input: unknown): SsoProvider {
  const provider = record(input)
  const code = string(provider.providerCode)
  if (!/^[a-zA-Z0-9_-]+$/.test(code)) return invalidResponse()
  return { providerCode: code, displayName: string(provider.displayName) }
}

function identityFrom(input: unknown): ExternalIdentity {
  const identity = record(input)
  return { ...providerFrom(identity), id: string(identity.id), subject: string(identity.subject) }
}

function listFrom<T>(value: unknown, parse: (item: unknown) => T): T[] {
  return Array.isArray(value) ? value.map(parse) : invalidResponse()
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
      ssoProviders: session.ssoProviders === undefined
        ? (session.ssoAvailable ? [{ providerCode: legacySsoProviderCode, displayName: '企业 SSO' }] : [])
        : listFrom(session.ssoProviders, providerFrom),
      externalIdentities: listFrom(session.externalIdentities ?? [], identityFrom),
      canUnlinkSso: session.canUnlinkSso === true,
      canLinkSso: session.canLinkSso === true,
      canAccessAdmin: session.canAccessAdmin === true,
    }
  },
}

const acknowledgement = { parse: (input: unknown) => { record(input) } }

function ssoPath(action: 'start' | 'link', providerCode?: string) {
  if (!providerCode || providerCode === legacySsoProviderCode) return '/auth/sso/' + action
  return '/auth/sso/' + encodeURIComponent(providerCode) + '/' + action
}

export const sessionApi = {
  get: (signal: AbortSignal) => request('/auth/session', sessionSchema, { signal, cache: 'no-store' }),
  login: (email: string, password: string) => request('/auth/login', acknowledgement, write({ email, password })),
  updateProfile: (profile: AccountProfile) => request('/auth/profile', acknowledgement, write(profile, 'PUT')),
  logout: () => request('/auth/logout', acknowledgement, write({})),
  selectWorkspace: (workspaceId: string) => request('/auth/workspace', acknowledgement, write({ workspaceId })),
  changePassword: (token: LoginToken, password: string) => request(
    token.mode === 'invite' ? '/auth/invitations/accept' : '/auth/password/reset',
    acknowledgement,
    write({ token: token.value, password }),
  ),
  startSso: (returnTo: string, providerCode?: string) => apiRoot + ssoPath('start', providerCode) + '?' + new URLSearchParams({ returnTo }),
  bindSso: (password: string, providerCode?: string) => request(ssoPath('link', providerCode), {
    parse: (input) => string(record(input).authorizationUrl),
  }, write({ password })),
  unbindSso: (id: string, password: string) => request('/auth/sso/unlink', acknowledgement, write({ id, password })),
}
