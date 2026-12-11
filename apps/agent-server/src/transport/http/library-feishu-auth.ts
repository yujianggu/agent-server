import type { IncomingMessage, ServerResponse } from 'node:http'
import { withAuditUser } from '../../audit-actor.js'
import type { FeishuOAuth } from '../../adapters/library-auth/service.js'
import type { SessionAuth } from '../../modules/auth/session-auth.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { createAuthLimits, readCookie, redirect, sessionCookie } from './auth-boundary.js'
import { HttpError, success } from './boundary.js'

export function createFeishuOAuthHttp(oauth: FeishuOAuth, sessions: SessionAuth, trustProxyIp = false) {
  const { chargeRequest: limit } = createAuthLimits(trustProxyIp)

  async function sessionFor(request: IncomingMessage) {
    const credential = readCookie(request, sessionCookie)
    return credential ? sessions.authenticate(credential) : null
  }

  return {
    async authorize(actor: Actor, request: IncomingMessage, response: ServerResponse) {
      const session = await sessionFor(request)
      if (!session || session.userId !== actor.userId) throw new HttpError('AUTH_REQUIRED', 401)
      limit(request, 'feishu-authorize', session.userId)
      return success(response, { url: await withAuditUser(session.userId, () => oauth.begin(actor, session)) })
    },
    async status(actor: Actor, response: ServerResponse) {
      return success(response, { connected: await oauth.connected(actor) })
    },
    async callback(url: URL, request: IncomingMessage, response: ServerResponse) {
      const states = url.searchParams.getAll('state')
      if (states.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(states[0]!)) return redirect(response, '/library?feishu=error')
      try {
        const session = await sessionFor(request)
        if (!session) return redirect(response, '/library?feishu=error')
        limit(request, 'feishu-callback', session.userId)
        const codes = url.searchParams.getAll('code')
        const code = url.searchParams.has('error') || codes.length !== 1 ? undefined : codes[0]
        const linked = await withAuditUser(session.userId, () => oauth.complete({ state: states[0]!, ...(code ? { code } : {}) }, session))
        return redirect(response, linked ? '/library?feishu=linked' : '/library?feishu=error')
      } catch (error) {
        if (!(error instanceof HttpError)) throw error
        return redirect(response, '/library?feishu=error')
      }
    },
  }
}

export type FeishuOAuthHttp = ReturnType<typeof createFeishuOAuthHttp>
