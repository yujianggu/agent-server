import { createHash, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabaseSessionAuth } from '../src/adapters/persistence/auth-sessions.js'
import { openDatabase, type Database } from '../src/adapters/persistence/database.js'

let database: Database

beforeAll(async () => {
  database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
}, 20_000)

afterAll(async () => {
  await database?.close()
})

async function createUser() {
  const userId = randomUUID()
  await database.transaction((tx) => tx.rows('INSERT INTO users (user_id, display_name) VALUES ($1, $1)', [userId]))
  return userId
}

describe('database session authentication', () => {
  it('authenticates a newly issued credential and stores only its digest', async () => {
    const userId = await createUser()
    const sessions = createDatabaseSessionAuth(database)
    const grant = await sessions.issue(userId, 2)
    const identity = await sessions.authenticate(grant.credential)

    expect(identity).toEqual({ sessionId: expect.any(String), userId, accountVersion: 2 })
    if (!identity) throw new Error('Expected the issued credential to authenticate')
    expect(grant.credential).not.toBe(identity.sessionId)
    expect(grant.expiresAt.getTime()).toBeGreaterThan(Date.now())
    expect(await sessions.isActive(identity)).toBe(true)
    expect(await sessions.isActive({ ...identity, userId: randomUUID() })).toBe(false)
    expect(await sessions.isActive({ ...identity, accountVersion: 3 })).toBe(false)
    expect(await sessions.authenticate(identity.sessionId)).toBe(null)

    const [row] = await database.transaction((tx) => tx.rows<{ id: string | number; credential_digest: string }>(
      'SELECT id, credential_digest FROM auth_sessions WHERE session_id = $1', [identity.sessionId],
    ))
    expect(BigInt(row!.id)).toBeGreaterThan(0n)
    expect(identity.sessionId).toMatch(/^[a-f0-9-]{36}$/)
    const digest = createHash('sha256').update(grant.credential).digest('hex')
    expect(row?.credential_digest).toBe(digest)
  })

  it('rejects malformed, unknown, and expired credentials', async () => {
    const userId = await createUser()
    const sessions = createDatabaseSessionAuth(database)
    const grant = await sessions.issue(userId, 1)
    const identity = await sessions.authenticate(grant.credential)
    if (!identity) throw new Error('Expected the issued credential to authenticate')
    await database.transaction((tx) => tx.rows(`
      UPDATE auth_sessions SET expires_at = $2 WHERE session_id = $1
    `, [identity.sessionId, new Date(0)]))

    expect(await sessions.authenticate(grant.credential)).toBe(null)
    expect(await sessions.isActive(identity)).toBe(false)
    expect(await sessions.authenticate('x'.repeat(43))).toBe(null)
    expect(await sessions.authenticate('*'.repeat(43))).toBe(null)
    expect(await sessions.authenticate('x'.repeat(1000))).toBe(null)
  })

  it('revokes a single session or all of a user’s sessions independently', async () => {
    const userId = await createUser()
    const otherUserId = await createUser()
    const sessions = createDatabaseSessionAuth(database)
    const first = await sessions.issue(userId, 1)
    const second = await sessions.issue(userId, 1)
    const unrelated = await sessions.issue(otherUserId, 1)
    const identity = await sessions.authenticate(first.credential)
    if (!identity) throw new Error('Expected the issued credential to authenticate')

    await sessions.revoke(identity.sessionId)
    await sessions.revoke(identity.sessionId)
    expect(await sessions.authenticate(first.credential)).toBe(null)
    expect(await sessions.isActive(identity)).toBe(false)
    expect(await sessions.authenticate(second.credential)).toMatchObject({ userId })

    await sessions.revokeAll(userId)
    expect(await sessions.authenticate(second.credential)).toBe(null)
    expect(await sessions.authenticate(unrelated.credential)).toMatchObject({ userId: otherUserId })
  })

  it('applies a bounded configured lifetime', async () => {
    const userId = await createUser()
    const ttlMs = 10 * 60 * 1_000
    const sessions = createDatabaseSessionAuth(database, { ttlMs })
    const startedAt = Date.now()
    const { expiresAt } = await sessions.issue(userId, 1)

    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(startedAt + ttlMs)
    expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + ttlMs)
    expect(() => createDatabaseSessionAuth(database, { ttlMs: 1.5 })).toThrow('Session lifetime')
    expect(() => createDatabaseSessionAuth(database, { ttlMs: 0 })).toThrow('Session lifetime')
    expect(() => createDatabaseSessionAuth(database, { ttlMs: 31 * 24 * 60 * 60 * 1_000 })).toThrow('Session lifetime')
  })
})
