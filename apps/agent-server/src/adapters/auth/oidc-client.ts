import { createHash, randomBytes } from 'node:crypto'
import * as openid from 'openid-client'
import { OidcLoginError, safeOidcReturnTo, type OidcLogin } from '../../modules/auth/oidc.js'
import { databaseDeadline } from '../persistence/auth-clock.js'
import type { Database } from '../persistence/database.js'

type OidcOptions = {
  issuer: URL
  issuerIdentifier?: string
  clientId: string
  clientSecret: string
  redirectUri: URL
  clientAuthentication?: 'client_secret_basic' | 'client_secret_post'
  flowLifetimeSeconds?: number
  fetch?: typeof fetch
}

type OidcFlow = {
  state: string
  nonce: string
  code_verifier: string
  return_to: string
  linking_session_id: string | null
}

const defaultFlowLifetimeSeconds = 600
const maxLinkingAuthenticationAge = 300
const randomCredentialPattern = /^[A-Za-z0-9_-]{43}$/

function validateHttpsUrl(url: URL): void {
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new OidcLoginError('OIDC_PROVIDER_UNAVAILABLE')
}

async function discover(options: OidcOptions) {
  try {
    const clientAuthentication = options.clientAuthentication === 'client_secret_post'
      ? openid.ClientSecretPost(options.clientSecret)
      : openid.ClientSecretBasic(options.clientSecret)
    const config = await openid.discovery(options.issuer, options.clientId, { client_secret: options.clientSecret }, clientAuthentication, {
      [openid.customFetch]: options.fetch,
      execute: [openid.enableNonRepudiationChecks],
      timeout: 10,
    })
    const metadata = config.serverMetadata()
    if (new URL(metadata.issuer).href !== options.issuer.href
      || (options.issuerIdentifier !== undefined && options.issuerIdentifier !== metadata.issuer)
      || !metadata.authorization_endpoint || !metadata.token_endpoint || !metadata.jwks_uri) {
      throw new OidcLoginError('OIDC_PROVIDER_UNAVAILABLE')
    }
    for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri]) {
      validateHttpsUrl(new URL(endpoint))
    }
    if (metadata.code_challenge_methods_supported && !metadata.code_challenge_methods_supported.includes('S256')) {
      throw new OidcLoginError('OIDC_PROVIDER_UNAVAILABLE')
    }
    return config
  } catch {
    throw new OidcLoginError('OIDC_PROVIDER_UNAVAILABLE')
  }
}

function validCallback(url: URL, expected: URL, credential: string) {
  if (url.origin !== expected.origin || url.pathname !== expected.pathname || url.username || url.password || url.hash) return false
  const states = url.searchParams.getAll('state')
  return states.length === 1 && randomCredentialPattern.test(states[0] ?? '') && randomCredentialPattern.test(credential)
    && url.searchParams.getAll('code').length + url.searchParams.getAll('error').length === 1
}

function classifyExchangeError(error: unknown) {
  if (error instanceof openid.ResponseBodyError && ['server_error', 'temporarily_unavailable'].includes(error.error)) {
    return new OidcLoginError('OIDC_PROVIDER_UNAVAILABLE')
  }
  if (error instanceof TypeError || (error instanceof openid.ClientError && ['OAUTH_TIMEOUT', 'OAUTH_RESPONSE_IS_NOT_CONFORM'].includes(error.code ?? ''))) {
    return new OidcLoginError('OIDC_PROVIDER_UNAVAILABLE')
  }
  return new OidcLoginError('OIDC_CALLBACK_INVALID')
}

export function createOidcLogin(database: Database, options: OidcOptions): OidcLogin {
  const lifetime = options.flowLifetimeSeconds ?? defaultFlowLifetimeSeconds
  const redirectUri = new URL(options.redirectUri)
  const issuer = new URL(options.issuer)
  validateHttpsUrl(issuer)
  validateHttpsUrl(redirectUri)
  if (!Number.isSafeInteger(lifetime) || lifetime < 1 || lifetime > 1800
    || issuer.search || redirectUri.search || !options.clientId || !options.clientSecret) {
    throw new OidcLoginError('OIDC_PROVIDER_UNAVAILABLE')
  }

  const flowKey = (credential: string) => createHash('sha256').update(JSON.stringify([
    options.issuerIdentifier ?? issuer.href, options.clientId, redirectUri.href, credential,
  ])).digest('hex')

  let pendingDiscovery: ReturnType<typeof discover> | undefined
  const getConfiguration = () => {
    pendingDiscovery ??= discover({ ...options, issuer }).catch(error => {
      pendingDiscovery = undefined
      throw error
    })
    return pendingDiscovery
  }

  return {
    async begin(returnTo, linkingSessionId) {
      const config = await getConfiguration()
      const flowCredential = randomBytes(32).toString('base64url')
      const state = openid.randomState()
      const nonce = openid.randomNonce()
      const codeVerifier = openid.randomPKCECodeVerifier()
      const authorizationUrl = openid.buildAuthorizationUrl(config, {
        ...(linkingSessionId ? { prompt: 'login', max_age: String(maxLinkingAuthenticationAge) } : {}),
        redirect_uri: redirectUri.href,
        scope: 'openid profile email',
        code_challenge: await openid.calculatePKCECodeChallenge(codeVerifier),
        code_challenge_method: 'S256',
        state,
        nonce,
      })
      await database.transaction(async tx => {
        await tx.run('DELETE FROM auth_oidc_flows WHERE expires_at <= clock_timestamp()')
        const expiresAt = await databaseDeadline(tx, lifetime * 1000)
        await tx.run(`INSERT INTO auth_oidc_flows
          (credential_digest, state, nonce, code_verifier, return_to, linking_session_id, expires_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [flowKey(flowCredential), state, nonce, codeVerifier, safeOidcReturnTo(returnTo), linkingSessionId ?? null, expiresAt])
      })
      return { authorizationUrl: authorizationUrl.href, flowCredential }
    },

    async complete(callbackUrl, flowCredential) {
      if (!validCallback(callbackUrl, redirectUri, flowCredential)) throw new OidcLoginError('OIDC_CALLBACK_INVALID')
      const flow = await database.transaction(async tx => {
        const key = [flowKey(flowCredential), callbackUrl.searchParams.get('state')]
        const [pending] = await tx.rows<OidcFlow>(`
          SELECT state, nonce, code_verifier, return_to, linking_session_id FROM auth_oidc_flows
          WHERE credential_digest = $1 AND state = $2 FOR UPDATE
        `, key)
        if (!pending) return null
        const claimed = await tx.run(`DELETE FROM auth_oidc_flows
          WHERE credential_digest = $1 AND state = $2 AND expires_at > clock_timestamp()`, key)
        return claimed ? pending : null
      })
      if (!flow) throw new OidcLoginError('OIDC_CALLBACK_INVALID')

      const config = await getConfiguration()
      const tokens = await openid.authorizationCodeGrant(config, callbackUrl, {
        expectedState: flow.state,
        expectedNonce: flow.nonce,
        pkceCodeVerifier: flow.code_verifier,
        maxAge: flow.linking_session_id ? maxLinkingAuthenticationAge : undefined,
      }).catch(error => { throw classifyExchangeError(error) })
      const claims = tokens.claims()
      if (!claims || typeof claims.iss !== 'string' || typeof claims.sub !== 'string' || !/^[\x20-\x7e]{1,255}$/.test(claims.sub)) {
        throw new OidcLoginError('OIDC_CALLBACK_INVALID')
      }
      return {
        issuer: claims.iss,
        subject: claims.sub,
        email: claims.email_verified === true && typeof claims.email === 'string' ? claims.email : undefined,
        displayName: typeof claims.name === 'string' ? claims.name : undefined,
        returnTo: flow.return_to,
        linkingSessionId: flow.linking_session_id ?? undefined,
      }
    },
  }
}
