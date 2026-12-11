import type { IncomingMessage } from 'node:http'
import { expect, test } from 'vitest'
import { authConfig, codexRuntimeConfig, configuredIdentityProviders, localAdminSetupOrigin } from '../src/auth-config.js'
import { IdentityProviderConfigurationError } from '../src/modules/auth/identity-provider-error.js'
import { validateRequestOrigin } from '../src/transport/http/boundary.js'

const publicOrigin = 'http://127.0.0.1:5173'
const managed = { AGENT_AUTH_MODE: 'managed', AGENT_PUBLIC_ORIGIN: publicOrigin }
const local = { ...managed, AGENT_ALLOW_LOOPBACK_HTTP: '1' }

function writeFrom(host: string, origin?: string): IncomingMessage {
  return { method: 'POST', headers: { host, origin } } as IncomingMessage
}

test('managed loopback HTTP requires explicit local opt-in', () => {
  expect(() => authConfig(managed)).toThrow()
  expect(() => authConfig({ ...managed, AGENT_ALLOW_LOOPBACK_HTTP: '0' })).toThrow()
  expect(authConfig(local)).toMatchObject({ mode: 'managed', publicOrigin })
})

test('offers initial admin setup only for loopback managed authentication on an embedded database', () => {
  for (const engine of ['pglite', 'sqlite'] as const) {
    expect(localAdminSetupOrigin(authConfig(local), engine)).toBe(publicOrigin)
    expect(localAdminSetupOrigin(authConfig({}), engine)).toBeUndefined()
    expect(localAdminSetupOrigin(authConfig({ ...local, AGENT_PUBLIC_ORIGIN: 'https://example.test' }), engine)).toBeUndefined()
  }
  for (const engine of ['postgres', 'mysql'] as const) {
    expect(localAdminSetupOrigin(authConfig(local), engine)).toBeUndefined()
  }
})

test.each(['http://agent.example', 'http://localhost.example:5173', 'http://192.0.2.1:5173'])(
  'local opt-in still rejects non-loopback managed origin %s', AGENT_PUBLIC_ORIGIN => {
    expect(() => authConfig({ ...local, AGENT_PUBLIC_ORIGIN })).toThrow()
  },
)

test('enterprise login still requires an HTTPS callback origin', () => {
  const oidc = { AGENT_OIDC_ISSUER: 'https://idp.example', AGENT_OIDC_CLIENT_ID: 'fixture', AGENT_OIDC_CLIENT_SECRET: 'fixture' }
  expect(() => authConfig({ ...local, ...oidc })).toThrow()
  expect(authConfig({ ...local, ...oidc, AGENT_PUBLIC_ORIGIN: 'https://agent.example' }).oidc?.redirectUri.protocol).toBe('https:')
})

test('permits managed local Codex on loopback with a local database', () => {
  expect(codexRuntimeConfig(authConfig(local), local)).toEqual({ mode: 'codex' })
  for (const overrides of [
    { AGENT_TRUST_PROXY_IP: '1' }, { DATABASE_URL: 'postgres://fixture' },
    { AGENT_PUBLIC_ORIGIN: 'https://agent.example' }, { AGENT_LIBRARY_ROOT: '/fixture' },
  ]) {
    const env = { ...local, ...overrides }
    expect(() => codexRuntimeConfig(authConfig(env), env)).toThrow()
  }
})

test.each(['127.0.0.1:5173', 'localhost:5173'])('permits a same-origin write through the local frontend at %s', host => {
  expect(() => validateRequestOrigin(writeFrom(host, 'http://' + host), publicOrigin, true)).not.toThrow()
})

test.each([
  ['localhost:8787', 'http://localhost:8787'],
  ['127.0.0.1:5173', 'http://localhost:5173'],
  ['localhost:5173', 'http://127.0.0.1:5173'],
  ['localhost:5173', 'http://localhost:8787'],
  ['localhost:5173', undefined],
  ['localhost.example:5173', 'http://localhost.example:5173'],
])('rejects a mismatched local request from %s with origin %s', (host, origin) => {
  expect(() => validateRequestOrigin(writeFrom(host!, origin), publicOrigin, true)).toThrow()
})

const secureManaged = { AGENT_AUTH_MODE: 'managed', AGENT_PUBLIC_ORIGIN: 'https://agent.example' }
const named = {
  providerCode: 'staff-id', displayName: '员工账号', issuer: 'https://idp.example/staff',
  clientId: 'staff-web', clientSecretEnv: 'STAFF_SECRET',
}

test('loads named OIDC providers alongside the original callback and syncs only public metadata', () => {
  const env = {
    ...secureManaged, AGENT_OIDC_ISSUER: 'https://legacy.example', AGENT_OIDC_CLIENT_ID: 'old',
    AGENT_OIDC_CLIENT_SECRET: 'test-old', STAFF_SECRET: 'test-staff',
    AGENT_OIDC_PROVIDERS_JSON: JSON.stringify([{ ...named, clientAuthentication: 'client_secret_post' }]),
  }
  const config = authConfig(env)
  expect(config.oidcProviders.map(provider => provider.redirectUri.pathname)).toEqual([
    '/api/v1/auth/sso/callback', '/api/v1/auth/sso/staff-id/callback',
  ])
  expect(config.oidcProviders[1]).toMatchObject({ clientSecret: env.STAFF_SECRET, clientAuthentication: 'client_secret_post' })
  expect(configuredIdentityProviders(config)).toEqual([
    { providerCode: 'default', displayName: '企业 SSO', issuer: env.AGENT_OIDC_ISSUER, adapterType: 'oidc' },
    { providerCode: 'staff-id', displayName: '员工账号', issuer: named.issuer, adapterType: 'oidc' },
  ])
})

test.each([
  [named, named], [named, { ...named, providerCode: 'other' }], [{ ...named, issuer: 'http://idp.example' }],
  [{ ...named, providerCode: 'default' }], [{ ...named, providerCode: 'migrated-1' }], [{ ...named, providerCode: '../other' }],
  [{ ...named, clientSecretEnv: 'MISSING' }], [{ ...named, clientAuthentication: 'none' }], [{ ...named, clientSecret: 'inline' }],
])('rejects ambiguous or incomplete named login configuration %#', (...providers) => {
  const env = { ...secureManaged, AGENT_OIDC_PROVIDERS_JSON: JSON.stringify(providers), STAFF_SECRET: 'fixture' }
  expect(() => authConfig(env)).toThrow()
})

test('rejects malformed provider JSON without echoing input, and requires managed HTTPS for all providers', () => {
  const readInvalidConfig = () => authConfig({ ...secureManaged, AGENT_OIDC_PROVIDERS_JSON: 'fixture-private' })
  expect(readInvalidConfig).toThrow(IdentityProviderConfigurationError)
  expect(readInvalidConfig).toThrow(/^Invalid AGENT_OIDC_PROVIDERS_JSON$/)
  const config = { AGENT_OIDC_PROVIDERS_JSON: JSON.stringify([named]), STAFF_SECRET: 'fixture' }
  expect(() => authConfig({ ...local, ...config })).toThrow()
  expect(() => authConfig({ ...config, AGENT_PUBLIC_ORIGIN: 'https://localhost' })).toThrow()
})

test('checks provider code, issuer, name and secret reference boundaries before startup', () => {
  const source = (changes: Partial<typeof named>) => authConfig({
    ...secureManaged, AGENT_OIDC_PROVIDERS_JSON: JSON.stringify([{ ...named, ...changes }]),
    STAFF_SECRET: 'fixture', staff_SECRET: 'fixture',
  })
  expect(source({ providerCode: 'a'.repeat(64), displayName: '名'.repeat(255), clientSecretEnv: 'staff_SECRET' }).oidcProviders).toHaveLength(1)
  expect(() => source({ providerCode: 'a'.repeat(65) })).toThrow()
  expect(() => source({ displayName: '名'.repeat(256) })).toThrow()
  expect(() => source({ issuer: 'https://' + 'x'.repeat(2041) })).toThrow()
  expect(() => source({ issuer: 'https:missing-slashes.example' })).toThrow()
  expect(() => source({ issuer: named.issuer + String.fromCharCode(0) })).toThrow()
  const legacyCollision = { ...secureManaged, AGENT_OIDC_ISSUER: named.issuer, AGENT_OIDC_CLIENT_ID: 'legacy',
    AGENT_OIDC_CLIENT_SECRET: 'fixture', STAFF_SECRET: 'fixture', AGENT_OIDC_PROVIDERS_JSON: JSON.stringify([named]) }
  expect(() => authConfig(legacyCollision)).toThrow(/distinct/)
})
