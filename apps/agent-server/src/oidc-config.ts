import { z } from 'zod'
import { IdentityProviderConfigurationError } from './modules/auth/identity-provider-error.js'

const clientAuthentication = z.enum(['client_secret_basic', 'client_secret_post'])
const issuerIdentifier = z.string().min(1).refine(value => {
  if (!value.startsWith('https://') || Buffer.byteLength(value) > 2048 || /[\s\x00-\x1f\x7f\\?#]/u.test(value)) return false
  const url = URL.canParse(value) ? new URL(value) : null
  return url?.protocol === 'https:' && !url.username && !url.password
})

const namedProvider = z.strictObject({
  providerCode: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).refine(code => code !== 'default' && !code.startsWith('migrated-')),
  displayName: z.string().trim().min(1).max(255),
  issuer: issuerIdentifier,
  clientId: z.string().min(1),
  clientSecretEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  clientAuthentication: clientAuthentication.default('client_secret_basic'),
})

function namedProviders(env: NodeJS.ProcessEnv) {
  const raw = env.AGENT_OIDC_PROVIDERS_JSON
  if (raw === undefined) return []
  let parsed
  try {
    parsed = z.array(namedProvider).max(32).parse(JSON.parse(raw))
  } catch {
    throw new IdentityProviderConfigurationError('Invalid AGENT_OIDC_PROVIDERS_JSON')
  }
  return parsed.map(({ clientSecretEnv, ...provider }) => {
    const clientSecret = env[clientSecretEnv]
    if (!clientSecret) throw new IdentityProviderConfigurationError(`Missing client secret for OIDC provider ${provider.providerCode}`)
    return { ...provider, clientSecret, legacy: false }
  })
}

function legacyProvider(env: NodeJS.ProcessEnv) {
  const { AGENT_OIDC_ISSUER: issuer, AGENT_OIDC_CLIENT_ID: clientId, AGENT_OIDC_CLIENT_SECRET: clientSecret } = env
  const auth = env.AGENT_OIDC_CLIENT_AUTH || undefined
  if (!issuer && !clientId && !clientSecret && !auth) return []
  const method = clientAuthentication.safeParse(auth ?? 'client_secret_basic')
  if (!method.success) throw new IdentityProviderConfigurationError('Invalid AGENT_OIDC_CLIENT_AUTH')
  if (!issuer || !clientId || !clientSecret) throw new IdentityProviderConfigurationError('Managed OIDC requires issuer, client ID, and client secret')
  if (!issuerIdentifier.safeParse(issuer).success) throw new IdentityProviderConfigurationError('AGENT_OIDC_ISSUER must be an HTTPS issuer URL')
  return [{ providerCode: 'default', displayName: '企业 SSO', issuer, clientId, clientSecret,
    clientAuthentication: method.data, legacy: true }]
}

export function oidcProviderConfig(env: NodeJS.ProcessEnv, mode: string, origin: URL | null) {
  const sources = [...legacyProvider(env), ...namedProviders(env)]
  if (!sources.length) return []
  if (mode !== 'managed' || origin?.protocol !== 'https:') {
    throw new IdentityProviderConfigurationError('OIDC requires managed authentication and an HTTPS public origin')
  }
  if (new Set(sources.map(source => source.providerCode)).size !== sources.length
    || new Set(sources.map(source => source.issuer)).size !== sources.length) {
    throw new IdentityProviderConfigurationError('OIDC providers must have distinct codes and issuers')
  }
  return sources.map(({ issuer, ...source }) => ({
    ...source, issuerIdentifier: issuer, issuer: new URL(issuer),
    redirectUri: new URL(source.legacy ? '/api/v1/auth/sso/callback' : `/api/v1/auth/sso/${source.providerCode}/callback`, origin),
  }))
}
