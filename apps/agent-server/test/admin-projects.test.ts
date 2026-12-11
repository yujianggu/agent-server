import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { expect, test } from 'vitest'
import { createDatabaseAccounts } from '../src/adapters/persistence/auth-accounts.js'
import { createDatabaseSessionAuth } from '../src/adapters/persistence/auth-sessions.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { createAgentServer } from '../src/server.js'
import { createManagedAuth } from '../src/transport/http/auth.js'

const adminPath = '/admin/projects'
const publicOrigin = 'https://agent.example'

for (const engine of ['pglite', 'sqlite'] as const) {
  test('lists platform project metadata for an active administrator on ' + engine, async t => {
    const db = await openDatabase({ databaseUrl: engine === 'sqlite' ? 'sqlite::memory:' : undefined })
    const accounts = createDatabaseAccounts(db)
    const sessions = createDatabaseSessionAuth(db)
    const store = new Store(db)
    const admin = { userId: randomUUID() }
    const member = { userId: randomUUID() }
    const other = { userId: randomUUID() }
    const managedAuth = createManagedAuth({ publicOrigin, sessions, accounts })
    const app = createAgentServer({ store, managedAuth, provider: new MockProvider() })
    t.onTestFinished(() => app.close())
    for (const actor of [admin, member, other]) await store.ensureLocalActor(actor)
    await accounts.setPlatformRole(admin.userId, 'admin')
    const origin = await app.start(0)

    function request(path: string, headers: Record<string, string> = {}, method = 'GET') {
      return new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest(origin + '/api/v1' + path, {
          method, headers: { Host: 'agent.example', Origin: publicOrigin, ...headers },
        }, async response => {
          const chunks = []
          for await (const chunk of response) chunks.push(chunk)
          resolve({ status: response.statusCode!, body: Buffer.concat(chunks).toString('utf8') })
        })
        req.on('error', reject)
        req.end()
      })
    }

    async function headersFor(userId: string) {
      const grant = await sessions.issue(userId, 1)
      const Cookie = '__Host-agent_session=' + grant.credential
      const session = await request('/auth/session', { Cookie })
      return { Cookie, 'X-Agent-Session-Context': JSON.parse(session.body).data.context as string }
    }

    const adminHeaders = await headersFor(admin.userId)
    const memberHeaders = await headersFor(member.userId)
    expect((await request(adminPath)).status).toBe(401)
    expect((await request(adminPath, memberHeaders)).status).toBe(403)
    expect(await request(adminPath, adminHeaders)).toMatchObject({
      status: 200, body: JSON.stringify({ success: true, data: { items: [], total: 0 } }),
    })

    const memberProject = '9007199254740993'
    const foreignProject = '9007199254740992'
    const adminProject = '9007199254740994'
    const removedProject = '9007199254740995'
    const owner = { displayName: '甲设备负责人', username: 'maintenance_owner' }
    const createdAt = new Date('2026-12-01T02:00:00.000Z')
    const removedAt = new Date('2026-12-03T02:30:00.000Z')
    await db.transaction(async tx => {
      await tx.run('UPDATE users SET display_name = $2, username = $3 WHERE user_id = $1',
        [member.userId, owner.displayName, owner.username])
      for (const row of [
        { actor: member, id: memberProject, name: '设备巡检 100%', removed: null },
        { actor: other, id: foreignProject, name: '设备巡检 100%', removed: null },
        { actor: admin, id: adminProject, name: '值班检查', removed: null },
        { actor: member, id: removedProject, name: '旧巡检', removed: removedAt },
      ]) {
        await tx.run(`INSERT INTO projects (id, name, description, created_at, removed_at, owner_user_id)
          VALUES (CAST($1 AS BIGINT), $2, $3, $4, $5, $6)`,
        [row.id, row.name, 'private project description', createdAt, row.removed, row.actor.userId])
      }
    })

    const mine = { id: memberProject, name: '设备巡检 100%', owner, createdAt: createdAt.toISOString(), removedAt: null }
    const removed = { ...mine, id: removedProject, name: '旧巡检', removedAt: removedAt.toISOString() }
    const otherProject = expect.objectContaining({ id: foreignProject, name: mine.name })
    async function list(query: string) {
      const result = await request(adminPath + query, adminHeaders)
      expect(result.status).toBe(200)
      return JSON.parse(result.body).data
    }

    expect(await list('?pageSize=1')).toEqual({ items: [expect.objectContaining({ id: adminProject })], total: 3 })
    expect(await list('?page=2&pageSize=1')).toEqual({ items: [mine], total: 3 })
    expect(await list('?page=3&pageSize=1')).toEqual({ items: [otherProject], total: 3 })
    expect(await list('?page=4&pageSize=1')).toEqual({ items: [], total: 3 })
    expect(await list('?keyword=100%25')).toEqual({ items: [mine, otherProject], total: 2 })
    expect(await list('?keyword=%25%25')).toEqual({ items: [], total: 0 })
    expect(await list('?keyword=MAINTENANCE_OWNER')).toEqual({ items: [mine], total: 1 })
    expect(await list('?keyword=设备负责人')).toEqual({ items: [mine], total: 1 })
    expect(await list('?status=removed')).toEqual({ items: [removed], total: 1 })
    expect(await list('?status=all')).toEqual({ items: [removed, expect.objectContaining({ id: adminProject }), mine, otherProject], total: 4 })

    const detail = await request(adminPath + '/' + memberProject, adminHeaders)
    expect(detail.status).toBe(200)
    expect(JSON.parse(detail.body).data).toEqual(mine)
    const removedDetail = await request(adminPath + '/' + removedProject, adminHeaders)
    expect(removedDetail.status).toBe(200)
    expect(JSON.parse(removedDetail.body).data).toEqual(removed)
    expect((await request(adminPath + '/' + memberProject, memberHeaders)).status).toBe(403)
    expect((await request('/projects/' + memberProject, adminHeaders)).status).toBe(403)
    expect((await request(adminPath + '/' + foreignProject, adminHeaders)).status).toBe(200)
    expect((await request(adminPath + '/' + (await store.personalProject(admin)).id, adminHeaders)).status).toBe(404)
    expect((await request(adminPath + '/' + memberProject, adminHeaders, 'DELETE')).status).toBe(404)

    for (const query of ['?workspaceId=obsolete', '?page=0', '?page=1&page=2', '?pageSize=101',
      '?status=unknown', '?keyword=%00', '/9223372036854775808', '/' + memberProject + '?page=1']) {
      expect((await request(adminPath + query, adminHeaders)).status).toBe(400)
    }
  })
}
