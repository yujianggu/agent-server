import { idSchema } from '@agent-server/protocol'

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export function validateManagedOrigin(publicOrigin: string | undefined, allowLoopbackHttp: boolean) {
  const origin = publicOrigin ? new URL(publicOrigin) : null
  if (origin && origin.origin === publicOrigin && (origin.protocol === 'https:'
    || (allowLoopbackHttp && origin.protocol === 'http:' && loopbackHosts.has(origin.hostname)))) return
  throw new Error('Managed authentication requires HTTPS or explicitly enabled loopback HTTP')
}

export function authConfig(env: NodeJS.ProcessEnv) {
  const mode = env.AGENT_AUTH_MODE ?? 'development'
  if (mode !== 'development' && mode !== 'managed') throw new Error('AGENT_AUTH_MODE must be development or managed')
  const publicOrigin = env.AGENT_PUBLIC_ORIGIN
  const origin = publicOrigin ? new URL(publicOrigin) : null
  if (origin && origin.origin !== publicOrigin) throw new Error('AGENT_PUBLIC_ORIGIN must be an origin')
  if (mode === 'development' && origin && !loopbackHosts.has(origin.hostname)) {
    throw new Error('Development authentication requires a loopback origin')
  }
  const allowLoopbackHttp = env.AGENT_ALLOW_LOOPBACK_HTTP === '1'
  if (mode === 'managed') validateManagedOrigin(publicOrigin, allowLoopbackHttp)
  const { AGENT_OIDC_ISSUER, AGENT_OIDC_CLIENT_ID, AGENT_OIDC_CLIENT_SECRET } = env
  const configuredClientAuth = env.AGENT_OIDC_CLIENT_AUTH || undefined
  if (![undefined, 'client_secret_basic', 'client_secret_post'].includes(configuredClientAuth)) {
    throw new Error('Invalid AGENT_OIDC_CLIENT_AUTH')
  }
  const oidcEnabled = Boolean(AGENT_OIDC_ISSUER || AGENT_OIDC_CLIENT_ID || AGENT_OIDC_CLIENT_SECRET || configuredClientAuth)
  if (oidcEnabled && origin?.protocol !== 'https:') throw new Error('OIDC requires an HTTPS public origin')
  if (oidcEnabled && (!AGENT_OIDC_ISSUER || !AGENT_OIDC_CLIENT_ID || !AGENT_OIDC_CLIENT_SECRET || mode !== 'managed')) {
    throw new Error('Managed OIDC requires issuer, client ID, and client secret')
  }
  const issuer = AGENT_OIDC_ISSUER ? new URL(AGENT_OIDC_ISSUER) : undefined
  if (issuer && (issuer.protocol !== 'https:' || issuer.username || issuer.password || issuer.search || issuer.hash)) {
    throw new Error('AGENT_OIDC_ISSUER must be an HTTPS issuer URL')
  }
  const clientAuthentication = configuredClientAuth === 'client_secret_post' ? 'client_secret_post' as const : 'client_secret_basic' as const
  return {
    mode, publicOrigin, allowLoopbackHttp,
    trustProxyIp: env.AGENT_TRUST_PROXY_IP === '1',
    oidc: issuer && AGENT_OIDC_CLIENT_ID && AGENT_OIDC_CLIENT_SECRET && origin ? {
      issuer, issuerIdentifier: AGENT_OIDC_ISSUER, clientId: AGENT_OIDC_CLIENT_ID, clientSecret: AGENT_OIDC_CLIENT_SECRET, clientAuthentication,
      redirectUri: new URL('/api/v1/auth/sso/callback', origin),
    } : undefined,
  }
}

export function defaultDataDirectory(mode: string, providerMode: string) {
  if (mode === 'managed') return '.agent-server/managed-data'
  return providerMode === 'mock' ? '.agent-server/mock-data' : '.agent-server/data'
}

export function managedCodexUser(config: ReturnType<typeof authConfig>, provider: 'codex' | 'mock', env: NodeJS.ProcessEnv) {
  if (config.mode !== 'managed') return undefined
  if (env.AGENT_LIBRARY_ROOT) throw new Error('Managed authentication does not support AGENT_LIBRARY_ROOT')
  if (provider === 'mock') return undefined

  const user = idSchema.safeParse(env.AGENT_LOCAL_CODEX_USER_ID)
  if (!user.success || !config.allowLoopbackHttp || !config.publicOrigin?.startsWith('http://')
    || config.trustProxyIp || env.DATABASE_URL) {
    throw new Error('Managed Codex requires an explicit local user, loopback HTTP, and a local database')
  }
  return user.data
}
