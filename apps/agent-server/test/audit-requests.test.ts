import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/mock.js'
import { createAgentServer } from '../src/server.js'

test('attributes concurrent authenticated writes to their own users and later system writes to system', async t => {
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  const store = new Store(database)
  const workspaceId = randomUUID()
  const actors = [0, 1].map(() => ({ workspaceId, userId: randomUUID() }))
  const app = createAgentServer({ store, provider: new MockProvider(),
    identity: request => actors.find(actor => actor.userId === request.headers['x-fixture-identity']) ?? null })
  t.onTestFinished(() => app.close())
  for (const actor of actors) await store.ensureLocalActor(actor)
  const origin = await app.start(0)

  const created = await Promise.all(actors.map(async (actor, index) => {
    const response = await fetch(origin + '/api/v1/experts', {
      method: 'POST', headers: {
        'Content-Type': 'application/json', 'X-Fixture-Identity': actor.userId,
        'X-Audit-User-Id': 'spoofed',
      }, body: JSON.stringify({ name: '审计专家 ' + index, code: 'audit-' + index, instruction: '总结内容' }),
    })
    expect(response.status).toBe(201)
    const { data } = await response.json() as { data: { id: string } }
    return { id: data.id, userId: actor.userId }
  }))

  const recorded = () => database.transaction(tx => tx.rows<{
    id: number | string; created_at: Date; updated_at: Date; created_by_user_id: string; updated_by_user_id: string
  }>(`SELECT id, created_at, updated_at, created_by_user_id, updated_by_user_id
      FROM experts WHERE workspace_id = $1`, [workspaceId]).then(rows => rows.map(row => ({ ...row, id: String(row.id) }))))
  const before = await recorded()
  for (const expert of created) {
    expect(before.find(row => row.id === expert.id)).toMatchObject({
      created_at: expect.any(Date), updated_at: expect.any(Date),
      created_by_user_id: expert.userId, updated_by_user_id: expert.userId,
    })
  }

  const expert = created[0]!
  await database.transaction(tx => tx.rows(
    'UPDATE experts SET removed_at = $3 WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)', [workspaceId, expert.id, new Date()],
  ))
  const after = (await recorded()).find(row => row.id === expert.id)!
  const previous = before.find(row => row.id === expert.id)!
  expect(after.created_at).toEqual(previous.created_at)
  expect(after.created_by_user_id).toBe(expert.userId)
  expect(after.updated_by_user_id).toBe('system')
  expect(after.updated_at.getTime()).toBeGreaterThanOrEqual(previous.updated_at.getTime())
})
