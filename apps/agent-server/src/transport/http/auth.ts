import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { idSchema } from '@agent-server/protocol'
import { z } from 'zod'
import { withAuditUser } from '../../audit-actor.js'
import { validateManagedOrigin } from '../../auth-config.js'
import { accountProfileSchema, normalizeLoginEmail, type AccountIdentity, type AuthAccounts } from '../../modules/auth/accounts.js'
import { OidcLoginError, type OidcLogin } from '../../modules/auth/oidc.js'
import type { AuthenticatedSession, SessionAuth } from '../../modules/auth/session-auth.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { createAuthLimits, flowCookie, readCookie, redirect, returnPath, sessionCookie, setCookie, workspaceCookie } from './auth-boundary.js'
import { HttpError, parse, readJson, success } from './boundary.js'

export type ManagedLoginProvider = {
  providerCode: string
  displayName: string
  issuer: string
  login: OidcLogin
  legacy?: boolean
}

function providerCookie(provider: ManagedLoginProvider) {
  return provider.legacy ? flowCookie : flowCookie + '_' + provider.providerCode
}

type ManagedOptions = {
  accounts: AuthAccounts
  sessions: SessionAuth
  publicOrigin: string
  allowLoopbackHttp?: boolean
  providers?: readonly ManagedLoginProvider[]
  trustProxyIp?: boolean
}

const password = z.string().min(1).max(1024)
const linkToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const passwordInput = z.strictObject({ email: z.email().trim().max(254), password })
const tokenInput = z.strictObject({ token: linkToken, password })
const linkInput = z.strictObject({ password })
const identityId = z.string().regex(/^[1-9][0-9]{0,18}$/).refine(value => value.length < 19 || value <= '9223372036854775807')
const unlinkInput = z.strictObject({ id: identityId, password })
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

export function createManagedAuth({ accounts, sessions, publicOrigin, providers = [], trustProxyIp = false, allowLoopbackHttp = false }: ManagedOptions) {
  validateManagedOrigin(publicOrigin, allowLoopbackHttp && providers.length === 0)
  const providerByCode = new Map(providers.map(provider => [provider.providerCode, provider]))
  const legacyProvider = providers.find(provider => provider.legacy)
  const ssoProviders = providers.map(({ providerCode, displayName }) => ({ providerCode, displayName }))
  const limit = createAuthLimits(trustProxyIp)

  async function current(request: IncomingMessage) {
    const credential = readCookie(request, sessionCookie)
    const session = credential ? await sessions.authenticate(credential) : null
    if (!session) return null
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
    const hasPassword = Boolean(auth && await accounts.hasLocalPassword(auth.session.userId))
    const externalIdentities = auth ? await accounts.listExternalIdentities(auth.session.userId) : []
    const user = auth?.user
    return success(response, {
      mode: 'managed', ssoAvailable: providers.length > 0, ssoProviders, externalIdentities,
      user: user ? { id: user.id, username: user.username, displayName: user.displayName, avatarKey: user.avatarKey, platformRole: user.platformRole } : null,
      workspaces, workspaceId,
      context: auth ? sessionContext(auth.session, workspaceId) : null,
      canLinkSso: providers.length > 0 && hasPassword,
      canUnlinkSso: hasPassword && externalIdentities.length > 0,
      canAccessAdmin: Boolean(workspaceId && user?.platformRole === 'admin'),
    })
  }

  async function checkCurrentContext(request: IncomingMessage, session: AuthenticatedSession) {
    const { workspaceId } = await workspaceView(request, session)
    requireContext(request, session, workspaceId)
  }

  async function issue(request: IncomingMessage, response: ServerResponse, proof: AccountIdentity, stillValid: () => Promise<boolean>) {
    const grant = await withAuditUser(proof.userId, () => sessions.issue(proof.userId, proof.authVersion))
    let ready = false
    try {
      if (!await stillValid()) return false
      const previous = await current(request)
      const recorded = await withAuditUser(proof.userId, () => accounts.recordSuccessfulLogin(proof.userId, proof.authVersion))
      if (!recorded) return false
      if (previous) await withAuditUser(proof.userId, () => sessions.revoke(previous.session.sessionId))
      ready = true
    } finally {
      if (!ready) {
        const issued = await sessions.authenticate(grant.credential)
        if (issued) await withAuditUser(proof.userId, () => sessions.revoke(issued.sessionId))
      }
    }
    setCookie(response, sessionCookie, grant.credential, Math.max(0, Math.ceil((grant.expiresAt.getTime() - Date.now()) / 1000)))
    setCookie(response, workspaceCookie, '', 0)
    return true
  }

  async function passwordLogin(request: IncomingMessage, response: ServerResponse) {
    const input = parse(passwordInput, await readJson(request))
    limit(request, 'login', normalizeLoginEmail(input.email) ?? undefined)
    const proof = await accounts.authenticatePassword(input.email, input.password)
    if (!proof) throw new HttpError('AUTH_INVALID_CREDENTIALS', 401)
    const issued = await issue(request, response, proof,
      () => accounts.passwordVersionMatches(proof.userId, proof.version, proof.authVersion))
    if (!issued) throw new HttpError('AUTH_INVALID_CREDENTIALS', 401)
    return success(response, {})
  }

  async function consumeAccountToken(request: IncomingMessage, response: ServerResponse, kind: 'invite' | 'reset') {
    limit(request, kind)
    const { token, password: secret } = parse(tokenInput, await readJson(request))
    const result = await (kind === 'invite' ? accounts.acceptInvite(token, secret) : accounts.resetPassword(token, secret))
    if (!result) throw new HttpError('AUTH_LINK_INVALID', 400)
    return success(response, {})
  }

  async function verifyPassword(userId: string, secret: string) {
    if (!await accounts.verifyUserPassword(userId, secret)) throw new HttpError('AUTH_INVALID_CREDENTIALS', 401)
  }

  async function unlinkSso(request: IncomingMessage, response: ServerResponse) {
    const { session } = await requireSession(request)
    limit(request, 'sso-unlink', session.userId)
    await checkCurrentContext(request, session)
    const { id, password: secret } = parse(unlinkInput, await readJson(request))
    await verifyPassword(session.userId, secret)
    const removed = await withAuditUser(session.userId, () => accounts.unbindExternalIdentity({
      userId: session.userId, authVersion: session.accountVersion, id,
    }))
    if (!removed) throw new HttpError('AUTH_UNLINK_REFUSED', 409)
    return success(response, {})
  }

  async function startSso(request: IncomingMessage, response: ServerResponse, url: URL, provider: ManagedLoginProvider, linking: boolean) {
    const link = linking ? await requireSession(request) : null
    limit(request, linking ? 'sso-link' : 'sso', link?.session.userId)
    if (link) {
      await checkCurrentContext(request, link.session)
      const { password: secret } = parse(linkInput, await readJson(request))
      await verifyPassword(link.session.userId, secret)
    }
    const destination = returnPath(url.searchParams.get('returnTo'))
    const { authorizationUrl, flowCredential } = link
      ? await withAuditUser(link.session.userId, () => provider.login.begin(destination, link.session.sessionId))
      : await provider.login.begin(destination)
    setCookie(response, providerCookie(provider), flowCredential, 600)
    return linking ? success(response, { authorizationUrl }) : redirect(response, authorizationUrl)
  }

  async function finishSso(request: IncomingMessage, response: ServerResponse, url: URL, provider: ManagedLoginProvider) {
    limit(request, 'sso-callback')
    const cookie = providerCookie(provider)
    const credential = readCookie(request, cookie)
    setCookie(response, cookie, '', 0)
    if (!credential) return redirect(response, '/login?error=sso')
    try {
      const identity = await provider.login.complete(new URL(url.pathname + url.search, publicOrigin), credential)
      if (identity.issuer !== provider.issuer) throw new OidcLoginError('OIDC_CALLBACK_INVALID')
      if (identity.linkingSessionId) {
        const auth = await current(request)
        const linked = auth?.session.sessionId === identity.linkingSessionId
          && await withAuditUser(auth.session.userId, () => accounts.bindExternalIdentity({
            issuer: identity.issuer, subject: identity.subject, userId: auth.session.userId, authVersion: auth.session.accountVersion,
          }))
        return redirect(response, linked ? returnPath(identity.returnTo) : '/login?error=sso_link')
      }
      const proof = await accounts.resolveExternalIdentity(identity)
      if (!proof) return redirect(response, '/login?error=sso_unbound')
      const issued = await issue(request, response, proof, async () => {
        const currentProof = await accounts.resolveExternalIdentity(identity)
        return currentProof?.userId === proof.userId && currentProof.authVersion === proof.authVersion
      })
      return redirect(response, issued ? returnPath(identity.returnTo) : '/login?error=sso')
    } catch (error) {
      if (!(error instanceof OidcLoginError)) throw error
      return redirect(response, '/login?error=sso')
    }
  }

  async function handle(url: URL, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = url.pathname.slice(authRoot.length)
    const ssoRoute = /^\/sso\/(?:([^/]+)\/)?(start|link|callback)$/.exec(path)
    if (ssoRoute) {
      const provider = ssoRoute[1] ? providerByCode.get(ssoRoute[1]) : legacyProvider
      if (!provider) throw new HttpError('NOT_FOUND', 404)
      switch (request.method + ' ' + ssoRoute[2]) {
        case 'GET start': return startSso(request, response, url, provider, false)
        case 'POST link': return startSso(request, response, url, provider, true)
        case 'GET callback': return finishSso(request, response, url, provider)
      }
    }
    switch (request.method + ' ' + path) {
      case 'GET /session': return showSession(request, response)
      case 'PUT /profile': {
        const { session } = await requireSession(request)
        await checkCurrentContext(request, session)
        limit(request, 'profile-update', session.userId)
        const profile = parse(accountProfileSchema, await readJson(request))
        const saved = await withAuditUser(session.userId, () => accounts.updateProfile(session.userId, session.accountVersion, profile))
        if (!saved) throw new HttpError('AUTH_REQUIRED', 401)
        return success(response, profile)
      }
      case 'POST /login': return passwordLogin(request, response)
      case 'POST /invitations/accept': return consumeAccountToken(request, response, 'invite')
      case 'POST /password/reset': return consumeAccountToken(request, response, 'reset')
      case 'POST /sso/unlink': return unlinkSso(request, response)
      case 'POST /logout': {
        const auth = await current(request)
        if (auth) {
          await checkCurrentContext(request, auth.session)
          await withAuditUser(auth.session.userId, () => sessions.revoke(auth.session.sessionId))
        }
        setCookie(response, sessionCookie, '', 0)
        setCookie(response, workspaceCookie, '', 0)
        for (const provider of providers) {
          const cookie = providerCookie(provider)
          if (readCookie(request, cookie)) setCookie(response, cookie, '', 0)
        }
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

  return { handle, authorize, canAccessAdmin: accounts.isPlatformAdmin, publicOrigin }
}

export type ManagedAuth = ReturnType<typeof createManagedAuth>
