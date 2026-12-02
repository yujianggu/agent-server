import { z } from 'zod'
import { ServiceError } from '../../service-error.js'
import type { FeishuOAuthConfig } from './config.js'

const authorizeEndpoint = 'https://accounts.feishu.cn/open-apis/authen/v1/authorize'
const tokenEndpoint = 'https://accounts.feishu.cn/oauth/v3/token'
const profileEndpoint = 'https://open.feishu.cn/open-apis/authen/v1/user_info'
const maxResponseSize = 64 * 1024
const token = z.string().min(1).max(8_192).regex(/^[!-~]+$/)
const seconds = z.number().int().positive().max(31_536_000)
const tokenResponse = z.object({
  code: z.literal(0),
  access_token: token,
  expires_in: seconds,
  token_type: z.string().regex(/^Bearer$/i),
  refresh_token: token.optional(),
  refresh_token_expires_in: seconds.optional(),
})
const profileResponse = z.object({
  code: z.literal(0),
  data: z.object({ open_id: z.string().min(1).max(128), tenant_key: z.string().min(1).max(128) }),
})
const rejectedGrants = new Set([20008, 20009, 20010, 20024, 20026, 20037, 20069, 20073])

export type FeishuTokens = z.infer<typeof tokenResponse>

function unavailable() {
  return new ServiceError('LIBRARY_FEISHU_UNAVAILABLE', 502)
}

async function readResponse(response: Response): Promise<unknown> {
  if (!response.body || Number(response.headers.get('content-length')) > maxResponseSize) {
    await response.body?.cancel()
    throw unavailable()
  }
  const reader = response.body.getReader()
  let size = 0
  const chunks: Uint8Array[] = []
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.length
      if (size > maxResponseSize) {
        await reader.cancel()
        throw unavailable()
      }
      chunks.push(chunk.value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } finally {
    reader.releaseLock()
  }
}

export function createFeishuRemote(config: FeishuOAuthConfig, request: typeof fetch) {
  async function send(url: string, init: RequestInit) {
    try {
      const response = await request(url, { ...init, signal: AbortSignal.timeout(8_000), redirect: 'error' })
      return { status: response.status, body: await readResponse(response) }
    } catch {
      throw unavailable()
    }
  }

  async function exchange(params: Record<string, string>): Promise<FeishuTokens | null> {
    const { status, body } = await send(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...params }),
    })
    if (status === 429 || status >= 500) throw unavailable()
    const parsed = tokenResponse.safeParse(body)
    if (parsed.success && status < 300) return parsed.data
    const failure = z.object({ code: z.number() }).safeParse(body)
    if (failure.success && rejectedGrants.has(failure.data.code)) return null
    throw unavailable()
  }

  return {
    authorize(state: string, challenge: string) {
      const url = new URL(authorizeEndpoint)
      url.search = new URLSearchParams({
        client_id: config.clientId, response_type: 'code', redirect_uri: config.redirectUri,
        scope: config.scopes.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256',
        target_tenant: config.tenantKey, prompt: 'consent',
      }).toString()
      return url.href
    },
    exchangeCode(code: string, verifier: string) {
      return exchange({ grant_type: 'authorization_code', code, redirect_uri: config.redirectUri, code_verifier: verifier })
    },
    refresh(refreshToken: string) {
      return exchange({ grant_type: 'refresh_token', refresh_token: refreshToken })
    },
    async subject(accessToken: string) {
      const { status, body } = await send(profileEndpoint, { headers: { Authorization: 'Bearer ' + accessToken } })
      if (status === 429 || status >= 500) throw unavailable()
      const parsed = profileResponse.safeParse(body)
      return status < 300 && parsed.success && parsed.data.data.tenant_key === config.tenantKey
        ? parsed.data.data.open_id : null
    },
  }
}
