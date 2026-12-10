import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { test, type TestContext } from 'vitest'
import { createOidcLogin } from '../src/adapters/auth/oidc-client.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { OidcLoginError } from '../src/modules/auth/oidc.js'

const issuer = new URL('https://login.example.test/enterprise')
const redirectUri = new URL('https://agent.example.test/api/v1/auth/sso/callback')
const clientId = 'agent-web-test'
const clientSecret = 'mock-idp-secret'
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
const mockJwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'issuer-key', use: 'sig', alg: 'RS256' }

type Scenario = 'ok' | 'invalid-signature' | 'invalid-nonce' | 'invalid-issuer' | 'invalid-audience' | 'expired-token'

function jwt(nonce: string, scenario: Scenario): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const header = encode({ alg: 'RS256', kid: mockJwk.kid })
  const claims = encode({
    iss: scenario === 'invalid-issuer' ? 'https://other.example.test' : issuer.href,
    sub: 'employee-501',
    aud: scenario === 'invalid-audience' ? 'another-client' : clientId,
    iat: now - 10,
    auth_time: now - 10,
    exp: now + (scenario === 'expired-token' ? -300 : 60),
    nonce: scenario === 'invalid-nonce' ? 'wrong-nonce' : nonce,
    email: 'employee@example.test',
    email_verified: true,
    name: '企业测试用户',
  })
  const message = `${header}.${claims}`
  const signature = sign('sha256', Buffer.from(message), scenario === 'invalid-signature' ? otherKey : keys.privateKey)
  return `${message}.${signature.toString('base64url')}`
}

async function mockIdentityProvider(t: TestContext, discoveryFailures: number) {
  const codes = new Map<string, { challenge: string; nonce: string; scenario: Scenario }>()
  let discoveries = 0
  let exchanges = 0
  const server = createServer((request, response) => {
    const send = (body: object, status = 200) => {
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    }
    const url = new URL(request.url ?? '/', issuer.origin)
    if (url.pathname === '/enterprise/.well-known/openid-configuration') {
      if (++discoveries <= discoveryFailures) {
        send({ error: 'temporarily_unavailable' }, 503)
        return
      }
      send({
        issuer: issuer.href,
        authorization_endpoint: new URL('/authorize', issuer).href,
        token_endpoint: new URL('/token', issuer).href,
        jwks_uri: new URL('/jwks', issuer).href,
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic'],
        id_token_signing_alg_values_supported: ['RS256'],
      })
      return
    }
    if (url.pathname === '/jwks') {
      send({ keys: [mockJwk] })
      return
    }
    if (url.pathname === '/authorize') {
      const challenge = url.searchParams.get('code_challenge')
      const nonce = url.searchParams.get('nonce')
      const state = url.searchParams.get('state')
      if (!challenge || !nonce || !state || url.searchParams.get('code_challenge_method') !== 'S256'
        || url.searchParams.get('redirect_uri') !== redirectUri.href || url.searchParams.get('client_id') !== clientId
        || url.searchParams.get('response_type') !== 'code' || !url.searchParams.get('scope')?.split(' ').includes('openid')) {
        send({ error: 'invalid_request' }, 400)
        return
      }
      const code = randomUUID()
      codes.set(code, { challenge, nonce, scenario: (url.searchParams.get('scenario') ?? 'ok') as Scenario })
      const callback = new URL(redirectUri)
      callback.search = new URLSearchParams({ state, code }).toString()
      response.writeHead(302, { Location: callback.href }).end()
      return
    }
    if (url.pathname === '/token' && request.method === 'POST') {
      exchanges++
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        const input = new URLSearchParams(Buffer.concat(chunks).toString())
        const code = input.get('code') ?? ''
        const grant = codes.get(code)
        const basic = /^Basic (\S+)$/.exec(request.headers.authorization ?? '')
        const clientCredentials = basic ? Buffer.from(basic[1]!, 'base64').toString().split(':').map(decodeURIComponent) : []
        const challenge = createHash('sha256').update(input.get('code_verifier') ?? '').digest('base64url')
        if (!grant || grant.challenge !== challenge || input.get('grant_type') !== 'authorization_code'
          || input.get('redirect_uri') !== redirectUri.href || clientCredentials[0] !== clientId || clientCredentials[1] !== clientSecret) {
          send({ error: 'invalid_grant' }, 400)
          return
        }
        codes.delete(code)
        send({ access_token: 'mock-idp-access-token', token_type: 'Bearer', id_token: jwt(grant.nonce, grant.scenario) })
      })
      return
    }
    send({ error: 'not_found' }, 404)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.onTestFinished(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
    server.closeAllConnections()
  }))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const localOrigin = `http://127.0.0.1:${address.port}`
  const fixtureFetch: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    assert.equal(url.origin, issuer.origin)
    return fetch(localOrigin + url.pathname + url.search, init)
  }

  return {
    fetch: fixtureFetch,
    get discoveries() { return discoveries },
    get exchanges() { return exchanges },
    async authorize(authorizationUrl: string, scenario: Scenario = 'ok') {
      const url = new URL(authorizationUrl)
      url.searchParams.set('scenario', scenario)
      const response = await fixtureFetch(url, { redirect: 'manual' })
      assert.equal(response.status, 302)
      return new URL(response.headers.get('Location') ?? '')
    },
  }
}

async function setup(t: TestContext, options: { flowLifetimeSeconds?: number; discoveryFailures?: number } = {}) {
  const identityProvider = await mockIdentityProvider(t, options.discoveryFailures ?? 0)
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  t.onTestFinished(() => database.close())
  const settings = { issuer, clientId, clientSecret, redirectUri, flowLifetimeSeconds: options.flowLifetimeSeconds }
  const oidc = createOidcLogin(database, { ...settings, fetch: identityProvider.fetch })
  return { oidc, identityProvider, database }
}

const invalidCallback = (error: unknown) => error instanceof OidcLoginError && error.code === 'OIDC_CALLBACK_INVALID'

test('exchanges a browser-bound PKCE flow once and returns only the verified identity', async t => {
  const { oidc, identityProvider } = await setup(t)
  const linkingSessionId = 'b24b4d3b-8133-46ee-9148-dc440efaa83a'
  const login = await oidc.begin('/c/first?view=full#latest', linkingSessionId)
  assert.ok(!login.authorizationUrl.includes(login.flowCredential))
  assert.equal(new URL(login.authorizationUrl).searchParams.get('prompt'), 'login')
  const callback = await identityProvider.authorize(login.authorizationUrl)
  const unrelatedFlow = await oidc.begin('/')
  await assert.rejects(oidc.complete(callback, unrelatedFlow.flowCredential), invalidCallback)
  const otherHost = new URL(callback.pathname + callback.search, 'https://elsewhere.example.test')
  await assert.rejects(oidc.complete(otherHost, login.flowCredential), invalidCallback)
  assert.equal(identityProvider.exchanges, 0)

  const attempts = await Promise.allSettled([oidc.complete(callback, login.flowCredential), oidc.complete(callback, login.flowCredential)])
  assert.deepEqual(attempts.filter(attempt => attempt.status === 'fulfilled').map(attempt => attempt.value), [{
    issuer: issuer.href, subject: 'employee-501', email: 'employee@example.test', displayName: '企业测试用户',
    returnTo: '/c/first?view=full#latest', linkingSessionId,
  }])
  const rejected = attempts.filter(attempt => attempt.status === 'rejected')
  assert.equal(rejected.length, 1)
  assert.ok(invalidCallback(rejected[0]?.reason))
  assert.equal(identityProvider.exchanges, 1)
})

test('rejects invalid ID token signature, nonce, issuer, audience and expiration', async t => {
  const { oidc, identityProvider } = await setup(t)
  const scenarios = ['invalid-signature', 'invalid-nonce', 'invalid-issuer', 'invalid-audience', 'expired-token'] as const
  for (const scenario of scenarios) {
    const login = await oidc.begin('/')
    const callback = await identityProvider.authorize(login.authorizationUrl, scenario)
    await assert.rejects(oidc.complete(callback, login.flowCredential), invalidCallback, scenario)
  }
  assert.equal(identityProvider.exchanges, scenarios.length)
})

test('normalizes unsafe return paths, rejects malformed state and expires unfinished flows', async t => {
  const { oidc, identityProvider } = await setup(t, { flowLifetimeSeconds: 1 })
  const login = await oidc.begin('/\\elsewhere.example.test')
  const callback = await identityProvider.authorize(login.authorizationUrl)
  const duplicateState = new URL(callback)
  duplicateState.searchParams.append('state', callback.searchParams.get('state') ?? '')
  await assert.rejects(oidc.complete(duplicateState, login.flowCredential), invalidCallback)

  const user = await oidc.complete(callback, login.flowCredential)
  assert.equal(user.returnTo, '/')
  assert.equal(user.linkingSessionId, undefined)

  const expiring = await oidc.begin('/')
  const secondCallback = await identityProvider.authorize(expiring.authorizationUrl)
  await delay(1_050)
  await assert.rejects(oidc.complete(secondCallback, expiring.flowCredential), invalidCallback)
  assert.equal(identityProvider.exchanges, 1)
})

test('does not call the identity provider at startup and retries an unsuccessful discovery', async t => {
  const { oidc, identityProvider } = await setup(t, { discoveryFailures: 1 })
  assert.equal(identityProvider.discoveries, 0)
  await assert.rejects(oidc.begin('/'), (error: unknown) => error instanceof OidcLoginError && error.code === 'OIDC_PROVIDER_UNAVAILABLE')
  const [first, second] = await Promise.all([oidc.begin('/'), oidc.begin('/')])
  assert.notEqual(first.flowCredential, second.flowCredential)
  assert.equal(identityProvider.discoveries, 2)
})

test('a different callback cannot claim the original flow even with its state and cookie', async t => {
  const { oidc, identityProvider, database } = await setup(t)
  const request = await oidc.begin('/')
  const callback = await identityProvider.authorize(request.authorizationUrl)
  const secondUri = new URL('/api/v1/auth/sso/other/callback', redirectUri)
  const another = createOidcLogin(database, { issuer, clientId, clientSecret, redirectUri: secondUri, fetch: identityProvider.fetch })
  const wrongCallback = new URL(secondUri)
  wrongCallback.search = callback.search
  await assert.rejects(another.complete(wrongCallback, request.flowCredential), invalidCallback)
  assert.equal(identityProvider.exchanges, 0)
  assert.equal((await oidc.complete(callback, request.flowCredential)).issuer, issuer.href)
})
