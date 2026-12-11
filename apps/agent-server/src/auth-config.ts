import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { modelIdSchema } from '@agent-server/protocol'
import { schemaVersion } from '../schema/index.mjs'
import { databaseTarget, type DatabaseOptions } from './adapters/persistence/database.js'
import { oidcProviderConfig } from './oidc-config.js'

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

function isLoopbackHttp(origin: URL) {
  return origin.protocol === 'http:' && loopbackHosts.has(origin.hostname)
}

export function validateManagedOrigin(publicOrigin: string | undefined, allowLoopbackHttp: boolean) {
  const origin = publicOrigin ? new URL(publicOrigin) : null
  if (origin && origin.origin === publicOrigin && (origin.protocol === 'https:'
    || (allowLoopbackHttp && isLoopbackHttp(origin)))) return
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

export function localAdminSetupOrigin(config: ReturnType<typeof authConfig>, engine: ReturnType<typeof databaseTarget>['engine']) {
  if (engine !== 'pglite' && engine !== 'sqlite') return undefined
  if (config.mode === 'managed' && config.allowLoopbackHttp && config.publicOrigin && isLoopbackHttp(new URL(config.publicOrigin))) {
    return config.publicOrigin
  }
}

export function configuredIdentityProviders(config: ReturnType<typeof authConfig>) {
  return config.oidcProviders.map(({ providerCode, displayName, issuerIdentifier }) => ({
    providerCode, displayName, issuer: issuerIdentifier, adapterType: 'oidc' as const,
  }))
}

export function runtimeStorage(repoRoot: string, env: NodeJS.ProcessEnv): DatabaseOptions & { dataDir: string } {
  const databaseUrl = env.DATABASE_URL
  const mode = env.AGENT_AUTH_MODE ?? 'development'
  const profile = mode === 'managed' ? 'managed-data' : env.AGENT_PROVIDER === 'mock' ? 'mock-data' : 'data'
  const publicOrigin = env.AGENT_PUBLIC_ORIGIN
  const localManaged = mode === 'managed' && env.AGENT_ALLOW_LOOPBACK_HTTP === '1'
    && publicOrigin && URL.canParse(publicOrigin) && isLoopbackHttp(new URL(publicOrigin))
  const local = mode === 'development' || localManaged
  const defaultDirectory = local && !databaseUrl ? `${profile}-v${schemaVersion}` : profile
  const dataDir = resolve(repoRoot, env.AGENT_DATA_DIR ?? `.agent-server/${defaultDirectory}`)
  const storage = { dataDir, databaseUrl }
  if (!local) return storage

  const target = databaseTarget(storage)
  if (target.engine === 'pglite' || (target.engine === 'sqlite' && target.path === ':memory:')) {
    return { ...storage, initialProjectRoot: `${dataDir}.projects` }
  }
  if (target.engine === 'sqlite') {
    // Each SQLite file gets a stable workspace outside the protected service data directory.
    const fileKey = createHash('sha256').update(resolve(target.path)).digest('hex')
    return { ...storage, initialProjectRoot: resolve(`${dataDir}.sqlite-projects`, fileKey) }
  }
  return storage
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
    if (mode !== 'codex' || config.mode !== 'managed') {
      throw new Error('The managed Codex container requires managed authentication and the Codex provider')
    }
    return { mode, container: containerConfig(env) }
  }
  if (mode === 'mock' && config.mode === 'managed' && !(config.allowLoopbackHttp && config.publicOrigin?.startsWith('http://'))) {
    throw new Error('Managed simulated execution requires explicitly enabled loopback HTTP')
  }
  if (mode === 'codex' && config.mode === 'managed' && (!config.allowLoopbackHttp
    || !config.publicOrigin?.startsWith('http://') || config.trustProxyIp || env.DATABASE_URL)) {
    throw new Error('Local managed Codex requires loopback HTTP, a local database, and no trusted proxy')
  }
  return { mode }
}
