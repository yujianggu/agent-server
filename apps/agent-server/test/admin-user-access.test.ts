import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { expect, it } from 'vitest'
import { createDatabaseAccounts } from '../src/adapters/persistence/auth-accounts.js'
import { createDatabaseSessionAuth } from '../src/adapters/persistence/auth-sessions.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { createAgentServer } from '../src/server.js'
import { createManagedAuth } from '../src/transport/http/auth.js'

it('requires a current platform administrator to change one user access setting at a time', async t => {
  const database = await openDatabase({})
  const accounts = createDatabaseAccounts(database)
  const sessions = createDatabaseSessionAuth(database)
  const store = new Store(database)
  const workspaceId = randomUUID()
  const adminId = randomUUID()
  const memberId = randomUUID()
  const publicOrigin = 'https://agent.example'
  const managedAuth = createManagedAuth({ publicOrigin, sessions, accounts })
  const app = createAgentServer({ store, managedAuth, userAccess: accounts, provider: new MockProvider() })
  t.onTestFinished(() => app.close())
  await store.ensureLocalActor({ userId: adminId, workspaceId })
  await store.ensureLocalActor({ userId: memberId, workspaceId })
  await accounts.setPlatformRole(adminId, 'admin')
  const origin = await app.start(0)

  function request(path: string, headers: Record<string, string>, body?: unknown) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest(origin + '/api/v1' + path, {
        method: body === undefined ? 'GET' : 'PUT',
        headers: { Host: 'agent.example', Origin: publicOrigin, 'Content-Type': 'application/json', ...headers },
      }, async response => {
        const chunks = []
        for await (const chunk of response) chunks.push(chunk)
        resolve({ status: response.statusCode!, body: Buffer.concat(chunks).toString('utf8') })
      })
      req.on('error', reject)
      req.end(JSON.stringify(body))
    })
  }
  async function headersFor(userId: string) {
    const grant = await sessions.issue(userId, 1)
    const Cookie = '__Host-agent_session=' + grant.credential
    const session = await request('/auth/session', { Cookie })
    return { Cookie, 'X-Agent-Session-Context': JSON.parse(session.body).data.context as string }
  }
  const admin = await headersFor(adminId)
  const member = await headersFor(memberId)
  const base = '/admin/users/' + memberId
  expect((await request(base + '/role', {}, { platformRole: 'admin' })).status).toBe(401)
  expect((await request(base + '/role', member, { platformRole: 'admin' })).status).toBe(403)
  expect((await request(base + '/active', member, { active: false })).status).toBe(403)
  expect((await request(base + '/role', { ...admin, 'X-Agent-Session-Context': 'outdated' }, { platformRole: 'admin' })).status).toBe(409)
  expect((await request(base + '/role', admin)).status).toBe(404)
  expect((await request(base + '/active?other=true', admin, { active: false })).status).toBe(400)
  expect((await request(base + '/role', admin, { platformRole: 'admin', active: true })).status).toBe(400)
  expect((await request(base + '/role', admin, { platformRole: 'owner' })).status).toBe(400)
  expect((await request(base + '/active', admin, { active: 'false' })).status).toBe(400)
  expect((await request(base + '/role', admin, { platformRole: 'admin' })).status).toBe(200)
  expect(await accounts.activeUser(memberId)).toMatchObject({ platformRole: 'admin' })
  expect((await request(base + '/active', admin, { active: false })).status).toBe(200)
  expect(await accounts.activeUser(memberId)).toBeNull()
  expect((await request('/admin/users/' + adminId + '/role', admin, { platformRole: 'member' })).status).toBe(409)
  expect((await request(base + '/active', admin, { active: true })).status).toBe(200)
  expect(await accounts.activeUser(memberId)).toMatchObject({ platformRole: 'admin' })
})
