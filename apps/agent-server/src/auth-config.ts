import { idSchema, modelIdSchema } from '@agent-server/protocol'
import { oidcProviderConfig } from './oidc-config.js'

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
  const oidcProviders = oidcProviderConfig(env, mode, origin)
  return {
    mode, publicOrigin, allowLoopbackHttp,
    trustProxyIp: env.AGENT_TRUST_PROXY_IP === '1',
    oidcProviders, oidc: oidcProviders.find(provider => provider.legacy),
  }
}

export function configuredIdentityProviders(config: ReturnType<typeof authConfig>) {
  return config.oidcProviders.map(({ providerCode, displayName, issuerIdentifier }) => ({
    providerCode, displayName, issuer: issuerIdentifier, adapterType: 'oidc' as const,
  }))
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

export interface CodexContainerConfig {
  image: string
  network: string
  gatewayUrl: string
  gatewayToken: string
  model: string
}

interface CodexRuntimeConfig {
  mode: 'codex' | 'mock'
  localUser?: string
  container?: CodexContainerConfig
}

function containerConfig(env: NodeJS.ProcessEnv): CodexContainerConfig {
  const image = env.AGENT_CODEX_CONTAINER_IMAGE
  const network = env.AGENT_CODEX_CONTAINER_NETWORK
  const gateway = env.AGENT_CODEX_GATEWAY_URL
  const gatewayToken = env.AGENT_CODEX_GATEWAY_TOKEN
  const model = modelIdSchema.safeParse(env.AGENT_CODEX_MODEL)
  if (!image || !/^[a-z0-9][a-z0-9./:_-]*@sha256:[0-9a-f]{64}$/.test(image)) {
    throw new Error('AGENT_CODEX_CONTAINER_IMAGE must be pinned by digest')
  }
  if (!network || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(network) || ['host', 'bridge', 'default', 'none'].includes(network)) {
    throw new Error('AGENT_CODEX_CONTAINER_NETWORK must be a dedicated Docker network')
  }
  const url = gateway ? new URL(gateway) : null
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('AGENT_CODEX_GATEWAY_URL must be an HTTPS gateway URL')
  }
  if (!gatewayToken || /[\s\x00-\x1f\x7f]/.test(gatewayToken) || !model.success) {
    throw new Error('Managed Codex requires AGENT_CODEX_GATEWAY_TOKEN and AGENT_CODEX_MODEL')
  }
  return { image, network, gatewayUrl: url.href, gatewayToken, model: model.data }
}

export function codexRuntimeConfig(config: ReturnType<typeof authConfig>, env: NodeJS.ProcessEnv): CodexRuntimeConfig {
  const mode = env.AGENT_PROVIDER ?? 'codex'
  if (mode !== 'mock' && mode !== 'codex') throw new Error('AGENT_PROVIDER must be codex or mock')
  if (config.mode === 'managed' && env.AGENT_LIBRARY_ROOT) throw new Error('Managed authentication does not support AGENT_LIBRARY_ROOT')
  const containerRequested = [env.AGENT_CODEX_CONTAINER_IMAGE, env.AGENT_CODEX_CONTAINER_NETWORK,
    env.AGENT_CODEX_GATEWAY_URL, env.AGENT_CODEX_GATEWAY_TOKEN].some(value => value !== undefined)
  if (containerRequested) {
    if (mode !== 'codex' || config.mode !== 'managed' || env.AGENT_LOCAL_CODEX_USER_ID !== undefined) {
      throw new Error('The managed Codex container requires managed authentication without a local account override')
    }
    return { mode, container: containerConfig(env) }
  }
  if (mode === 'mock' && config.mode === 'managed' && !(config.allowLoopbackHttp && config.publicOrigin?.startsWith('http://'))) {
    throw new Error('Managed simulated execution requires explicitly enabled loopback HTTP')
  }
  const localUser = managedCodexUser(config, mode, env)
  return localUser ? { mode, localUser } : { mode }
}
