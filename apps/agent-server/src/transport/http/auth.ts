import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { idSchema } from '@agent-server/protocol'
import { z } from 'zod'
import { withAuditUser } from '../../audit-actor.js'
import { validateManagedOrigin } from '../../auth-config.js'
import { normalizeLoginEmail, type AuthAccounts } from '../../modules/auth/accounts.js'
import { OidcLoginError, type OidcLogin } from '../../modules/auth/oidc.js'
import type { AuthenticatedSession, SessionAuth } from '../../modules/auth/session-auth.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { createAuthLimits, flowCookie, readCookie, redirect, returnPath, sessionCookie, setCookie, workspaceCookie } from './auth-boundary.js'
import { HttpError, parse, readJson, success } from './boundary.js'

type ManagedOptions = {
  accounts: AuthAccounts
  sessions: SessionAuth
  publicOrigin: string
  allowLoopbackHttp?: boolean
  oidc?: OidcLogin
  trustProxyIp?: boolean
  allowedUserId?: string
}

const password = z.string().min(1).max(1024)
const linkToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const passwordInput = z.strictObject({ email: z.email().trim().max(254), password })
const tokenInput = z.strictObject({ token: linkToken, password })
const linkInput = z.strictObject({ password })
const workspaceInput = z.strictObject({ workspaceId: idSchema })
const workspaceSelection = z.tuple([z.string(), idSchema])
const authRoot = '/api/v1/auth'
const contextHeader = 'x-agent-session-context'

function sessionContext(session: AuthenticatedSession, workspaceId: string | null) {
  return createHash('sha256').update(JSON.stringify([session.sessionId, workspaceId])).digest('base64url')
}

function requireContext(request: IncomingMessage, session: AuthenticatedSession, workspaceId: string | null) {
  if (request.headers[contextHeader] !== sessionContext(session, workspaceId)) throw new HttpError('AUTH_CONTEXT_CHANGED', 409)
}

export function createManagedAuth({ accounts, sessions, publicOrigin, oidc, trustProxyIp = false, allowLoopbackHttp = false, allowedUserId }: ManagedOptions) {
  validateManagedOrigin(publicOrigin, allowLoopbackHttp && !oidc)
  const limit = createAuthLimits(trustProxyIp)

  async function current(request: IncomingMessage) {
    const credential = readCookie(request, sessionCookie)
    const session = credential ? await sessions.authenticate(credential) : null
    if (!session || (allowedUserId && session.userId !== allowedUserId)) return null
    const user = await accounts.activeUser(session.userId)
    return user?.authVersion === session.accountVersion ? { session, user } : null
  }

  async function requireSession(request: IncomingMessage) {
    const auth = await current(request)
    if (!auth) throw new HttpError('AUTH_REQUIRED', 401)
    return auth
  }

  function requestedWorkspace(request: IncomingMessage, session: AuthenticatedSession) {
    const cookie = readCookie(request, workspaceCookie)
    if (!cookie) return null
    try {
      const parsed = workspaceSelection.safeParse(JSON.parse(cookie))
      return parsed.success && parsed.data[0] === session.sessionId ? parsed.data[1] : null
    } catch {
      return null
    }
  }

  async function authorize(request: IncomingMessage) {
    const { session } = await requireSession(request)
    const selection = requestedWorkspace(request, session)
    const workspaces = await accounts.workspaces(session.userId)
    const workspaceId = selection === null && workspaces.length === 1 ? workspaces[0]?.id : selection
    if (!workspaceId || !workspaces.some(workspace => workspace.id === workspaceId)) throw new HttpError('AUTH_WORKSPACE_REQUIRED', 403)
    requireContext(request, session, workspaceId)
    const actor: Actor = { userId: session.userId, workspaceId }
    return {
      actor,
      async isActive() {
        if (!await sessions.isActive(session)) return false
        const user = await accounts.activeUser(session.userId)
        return user?.authVersion === session.accountVersion && await accounts.hasWorkspace(session.userId, workspaceId)
      },
    }
  }

  async function workspaceView(request: IncomingMessage, session: AuthenticatedSession) {
    const workspaces = await accounts.workspaces(session.userId)
    const selection = requestedWorkspace(request, session)
    const workspaceId = workspaces.find(workspace => workspace.id === selection)?.id
      ?? (workspaces.length === 1 ? workspaces[0]?.id ?? null : null)
    return { selection, workspaces, workspaceId }
  }

  async function showSession(request: IncomingMessage, response: ServerResponse) {
    const auth = await current(request)
    const { selection, workspaces, workspaceId } = auth
      ? await workspaceView(request, auth.session) : { selection: null, workspaces: [], workspaceId: null }
    if (selection && selection !== workspaceId) setCookie(response, workspaceCookie, '', 0)
    return success(response, {
      mode: 'managed', ssoAvailable: Boolean(oidc),
      user: auth ? { id: auth.user.id, displayName: auth.user.displayName } : null, workspaces, workspaceId,
      context: auth ? sessionContext(auth.session, workspaceId) : null,
      canLinkSso: Boolean(oidc && auth && await accounts.hasLocalPassword(auth.session.userId)),
    })
  }

  async function checkCurrentContext(request: IncomingMessage, session: AuthenticatedSession) {
    const { workspaceId } = await workspaceView(request, session)
    requireContext(request, session, workspaceId)
  }

  async function issue(request: IncomingMessage, response: ServerResponse, proof: { userId: string; authVersion: number; version?: number }) {
    if (allowedUserId && proof.userId !== allowedUserId) throw new HttpError('AUTH_INVALID_CREDENTIALS', 401)
    const grant = await withAuditUser(proof.userId, () => sessions.issue(proof.userId, proof.authVersion))
    const user = await accounts.activeUser(proof.userId)
    if (user?.authVersion !== proof.authVersion || (proof.version !== undefined && !await accounts.passwordVersionMatches(proof.userId, proof.version))) {
      const issued = await sessions.authenticate(grant.credential)
      if (issued) await sessions.revoke(issued.sessionId)
      throw new HttpError('AUTH_INVALID_CREDENTIALS', 401)
    }
    const previous = await current(request)
    if (previous) await withAuditUser(proof.userId, () => sessions.revoke(previous.session.sessionId))
    setCookie(response, sessionCookie, grant.credential, Math.max(0, Math.ceil((grant.expiresAt.getTime() - Date.now()) / 1000)))
    setCookie(response, workspaceCookie, '', 0)
  }

  async function passwordLogin(request: IncomingMessage, response: ServerResponse) {
    const input = parse(passwordInput, await readJson(request))
    limit(request, 'login', normalizeLoginEmail(input.email) ?? undefined)
    const proof = await accounts.authenticatePassword(input.email, input.password)
    if (!proof) throw new HttpError('AUTH_INVALID_CREDENTIALS', 401)
    await issue(request, response, proof)
    return success(response, {})
  }

  async function consumeAccountToken(request: IncomingMessage, response: ServerResponse, kind: 'invite' | 'reset') {
    limit(request, kind)
    const { token, password: secret } = parse(tokenInput, await readJson(request))
    const result = await (kind === 'invite' ? accounts.acceptInvite(token, secret) : accounts.resetPassword(token, secret))
    if (!result) throw new HttpError('AUTH_LINK_INVALID', 400)
    return success(response, {})
  }

  async function startSso(request: IncomingMessage, response: ServerResponse, url: URL, linking: boolean) {
    if (!oidc) throw new HttpError('NOT_FOUND', 404)
    const link = linking ? await requireSession(request) : null
    limit(request, linking ? 'sso-link' : 'sso', link?.session.userId)
    if (link) {
      await checkCurrentContext(request, link.session)
      const { password: secret } = parse(linkInput, await readJson(request))
      if (!await accounts.verifyUserPassword(link.session.userId, secret)) throw new HttpError('AUTH_INVALID_CREDENTIALS', 401)
    }
    const destination = returnPath(url.searchParams.get('returnTo'))
    const { authorizationUrl, flowCredential } = link
      ? await withAuditUser(link.session.userId, () => oidc.begin(destination, link.session.sessionId))
      : await oidc.begin(destination)
    setCookie(response, flowCookie, flowCredential, 600)
    return linking ? success(response, { authorizationUrl }) : redirect(response, authorizationUrl)
  }

  async function finishSso(request: IncomingMessage, response: ServerResponse, url: URL) {
    if (!oidc) throw new HttpError('NOT_FOUND', 404)
    limit(request, 'sso-callback')
    const credential = readCookie(request, flowCookie)
    setCookie(response, flowCookie, '', 0)
    if (!credential) return redirect(response, '/login?error=sso')
    try {
      const identity = await oidc.complete(new URL(url.pathname + url.search, publicOrigin), credential)
      if (identity.linkingSessionId) {
        const auth = await current(request)
        const linked = auth?.session.sessionId === identity.linkingSessionId
          && await withAuditUser(auth.session.userId, () => accounts.bindExternalIdentity({
            issuer: identity.issuer, subject: identity.subject, userId: auth.session.userId, authVersion: auth.session.accountVersion,
          }))
        return redirect(response, linked ? returnPath(identity.returnTo) : '/login?error=sso_link')
      }
      const proof = await accounts.resolveExternalIdentity(identity)
      if (!proof) return redirect(response, '/login?error=sso')
      await issue(request, response, proof)
      return redirect(response, returnPath(identity.returnTo))
    } catch (error) {
      if (!(error instanceof OidcLoginError)) throw error
      return redirect(response, '/login?error=sso')
    }
  }

  async function handle(url: URL, request: IncomingMessage, response: ServerResponse): Promise<void> {
    switch (request.method + ' ' + url.pathname.slice(authRoot.length)) {
      case 'GET /session': return showSession(request, response)
      case 'POST /login': return passwordLogin(request, response)
      case 'POST /invitations/accept': return consumeAccountToken(request, response, 'invite')
      case 'POST /password/reset': return consumeAccountToken(request, response, 'reset')
      case 'GET /sso/start': return startSso(request, response, url, false)
      case 'POST /sso/link': return startSso(request, response, url, true)
      case 'GET /sso/callback': return finishSso(request, response, url)
      case 'POST /logout': {
        const auth = await current(request)
        if (auth) {
          await checkCurrentContext(request, auth.session)
          await withAuditUser(auth.session.userId, () => sessions.revoke(auth.session.sessionId))
        }
        setCookie(response, sessionCookie, '', 0)
        setCookie(response, workspaceCookie, '', 0)
        setCookie(response, flowCookie, '', 0)
        return success(response, {})
      }
      case 'POST /workspace': {
        const { session } = await requireSession(request)
        await checkCurrentContext(request, session)
        const { workspaceId } = parse(workspaceInput, await readJson(request))
        if (!await accounts.hasWorkspace(session.userId, workspaceId)) throw new HttpError('FORBIDDEN', 403)
        setCookie(response, workspaceCookie, JSON.stringify([session.sessionId, workspaceId]), 30 * 24 * 60 * 60)
        return success(response, {})
      }
      default: throw new HttpError('NOT_FOUND', 404)
    }
  }

  return { handle, authorize, publicOrigin }
}

export type ManagedAuth = ReturnType<typeof createManagedAuth>
