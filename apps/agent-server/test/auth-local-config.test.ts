import type { IncomingMessage } from 'node:http'
import { expect, test } from 'vitest'
import { authConfig } from '../src/auth-config.js'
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
