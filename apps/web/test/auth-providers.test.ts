import { afterEach, expect, it, vi } from 'vitest'
import { setSessionContext } from '../src/api/client'
import { sessionApi } from '../src/features/auth/session-api'
import { readLoginRoute } from '../src/features/auth/routes'

afterEach(() => {
  setSessionContext(null)
  vi.unstubAllGlobals()
})

const testPassword = 'test-password'
const provider = { providerCode: 'partner', displayName: '合作平台' }
const externalIdentity = { ...provider, id: '5', subject: 'member-51' }

function respond(data: object) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ success: true, data }))
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

it('reads login choices and the current user’s linked accounts', async () => {
  respond({ mode: 'managed', user: { id: '1', displayName: 'Alice' },
    ssoAvailable: true, ssoProviders: [provider], externalIdentities: [externalIdentity], canUnlinkSso: true })
  const session = await sessionApi.get(new AbortController().signal)
  expect(session).toMatchObject({ ssoProviders: [provider], externalIdentities: [externalIdentity], canUnlinkSso: true })
})

it.each(['alice', 'alice@example.test'])('submits %s through the same password login endpoint', async identifier => {
  const fetcher = respond({})
  await sessionApi.login(identifier, testPassword)
  const [url, init] = fetcher.mock.calls[0]!
  expect([url, init?.method, JSON.parse(String(init?.body))])
    .toEqual(['/api/v1/auth/login', 'POST', { identifier, password: testPassword }])
})

it('routes login and binding to the chosen provider and preserves the session context for changes', async () => {
  setSessionContext('current-context')
  const fetcher = respond({ authorizationUrl: 'https://id.example.test/authorize' })
  expect(sessionApi.startSso('/projects', 'partner')).toBe('/api/v1/auth/sso/partner/start?returnTo=%2Fprojects')
  await sessionApi.bindSso(testPassword, 'partner')
  await sessionApi.unbindSso('5', testPassword)
  expect(fetcher.mock.calls.map(([path, init]) => [path, init?.method, JSON.parse(String(init?.body)), new Headers(init?.headers).get('X-Agent-Session-Context')])).toEqual([
    ['/api/v1/auth/sso/partner/link', 'POST', { password: testPassword }, 'current-context'],
    ['/api/v1/auth/sso/unlink', 'POST', { id: '5', password: testPassword }, 'current-context'],
  ])
})

it('preserves the error that tells a user to bind an unrecognized identity', () => {
  expect(readLoginRoute('/login', '?error=sso_unbound').error).toBe('sso_unbound')
})

it('uses the original OIDC URLs when the server only advertises single sign-on', async () => {
  respond({ mode: 'managed', user: null, ssoAvailable: true })
  const session = await sessionApi.get(new AbortController().signal)
  expect(session.ssoProviders).toEqual([{ providerCode: 'default', displayName: '企业 SSO' }])
  expect(sessionApi.startSso('/', session.ssoProviders[0]?.providerCode)).toBe('/api/v1/auth/sso/start?returnTo=%2F')
  expect(session.externalIdentities).toEqual([])
})

it('rejects malformed provider codes in a session response', async () => {
  respond({ mode: 'managed', user: null, ssoAvailable: true,
    ssoProviders: [{ ...provider, providerCode: '../partner' }] })
  await expect(sessionApi.get(new AbortController().signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
})

it('submits editable account fields with the verified session context', async () => {
  setSessionContext('current-context')
  const fetcher = respond({})
  const profile = { displayName: '新显示名', avatarKey: null }
  await sessionApi.updateProfile(profile)
  const [url, init] = fetcher.mock.calls[0]!
  expect([url, init?.method, JSON.parse(String(init?.body)), new Headers(init?.headers).get('X-Agent-Session-Context')])
    .toEqual(['/api/v1/auth/profile', 'PUT', profile, 'current-context'])
})
