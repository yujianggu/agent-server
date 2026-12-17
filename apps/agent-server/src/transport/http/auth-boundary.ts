import type { IncomingMessage, ServerResponse } from 'node:http'
import { isIP } from 'node:net'
import { businessDashboardPagePath, conversationIdFromPath, isExpertPagePath, isLibraryPagePath, taskPagePath } from '@agent-server/protocol'
import { HttpError } from './boundary.js'

export const sessionCookie = '__Host-agent_session'
export const flowCookie = '__Host-agent_oidc'

export function readCookie(request: IncomingMessage, key: string) {
  const name = key + '='
  const matches = request.headers.cookie?.split(';').map(part => part.trim()).filter(part => part.startsWith(name))
  if (matches?.length !== 1) return undefined
  try {
    return decodeURIComponent(matches[0]!.slice(name.length))
  } catch {
    return undefined
  }
}

export function setCookie(response: ServerResponse, name: string, value: string, maxAge: number) {
  response.appendHeader('Set-Cookie', name + '=' + encodeURIComponent(value) + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + maxAge)
}

export function redirect(response: ServerResponse, path: string) {
  response.writeHead(303, { Location: path, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  response.end()
}

export function returnPath(value: string | null) {
  const origin = 'https://agent.invalid'
  if (!value?.startsWith('/') || value.startsWith('//') || value.includes('\\') || value.length > 2048) return '/'
  const url = new URL(value, origin)
  if (url.origin !== origin) return '/'
  if (isExpertPagePath(url.pathname) || isLibraryPagePath(url.pathname)
    || businessDashboardPagePath(url.pathname) || taskPagePath(url.pathname)) return url.pathname + url.search
  if (/^\/(?:chat|plugins|business-systems|auto-skill|vision-processing|intent-recognition(?:\/trigger-history)?)\/?$/.test(url.pathname)) return url.pathname + url.search
  if (/^\/admin(?:\/plugins(?:\/overview)?|\/skills(?:\/(?:sources|overview|installations|system(?:\/install)?))?|\/projects(?:\/[1-9]\d{0,18})?|\/(?:dictionaries|work-directories|market\/sources|settings\/overview|overview))?\/?$/.test(url.pathname)) return url.pathname + url.search
  if (url.pathname === '/' || conversationIdFromPath(url.pathname)
    || /^\/projects(?:\/(?:pinned|[1-9]\d{0,18}))?\/?$/.test(url.pathname)) return url.pathname + url.search
  return '/'
}

export function createAuthLimits(trustProxyIp: boolean) {
  const buckets = new Map<string, { attempts: number; expiresAt: number }>()
  let nextSweep = 0

  function charge(key: string, limit: number, periodMs: number) {
    const now = Date.now()
    if (now >= nextSweep) {
      for (const [id, bucket] of buckets) if (bucket.expiresAt <= now) buckets.delete(id)
      nextSweep = now + 30_000
    }
    const old = buckets.get(key)
    if (old && old.expiresAt > now) {
      if (old.attempts >= limit) throw new HttpError('AUTH_RATE_LIMIT', 429)
      buckets.set(key, { ...old, attempts: old.attempts + 1 })
      return
    }
    if (!old && buckets.size >= 10_000) throw new HttpError('AUTH_RATE_LIMIT', 429)
    buckets.set(key, { attempts: 1, expiresAt: now + periodMs })
  }

  function chargeAccount(action: string, account: string) {
    charge(action + ':account:' + account, 10, 15 * 60_000)
  }

  function chargeRequest(request: IncomingMessage, action: string, account?: string) {
    const forwarded = request.headers['x-real-ip']
    const remote = trustProxyIp && typeof forwarded === 'string' && isIP(forwarded)
      ? forwarded : request.socket.remoteAddress ?? 'unknown'
    charge(action + ':ip:' + remote, 60, 60_000)
    if (account) chargeAccount(action, account)
  }

  return { chargeRequest, chargeAccount }
}
