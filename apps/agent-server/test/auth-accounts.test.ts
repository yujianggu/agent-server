import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabaseAccounts } from '../src/adapters/persistence/auth-accounts.js'
import { openDatabase, type Database } from '../src/adapters/persistence/database.js'

const workspaceId = randomUUID()
const verifiedPassword = 'correct horse battery staple'
const resetPassword = 'a separate memorable password'
const issuer = `https://identity.example.test/${workspaceId}`
const address = (name: string) => `${name}+${workspaceId}@example.test`

describe('database accounts', () => {
  let database: Database
  let accounts: ReturnType<typeof createDatabaseAccounts>

  beforeAll(async () => {
    database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
    await database.transaction((tx) => tx.rows('INSERT INTO workspaces (workspace_id, name) VALUES ($1, $2)', [workspaceId, 'Engineering']))
    accounts = createDatabaseAccounts(database)
  })

  afterAll(async () => database?.close())

  async function onboard(email: string) {
    const invite = await accounts.createInvite({ email, workspaceId, displayName: email.split('@')[0] })
    expect(invite).not.toBeNull()
    const user = await accounts.acceptInvite(invite!.token, verifiedPassword)
    expect(user).not.toBeNull()
    return user!
  }

  it('enforces an eight-character minimum for invitations and resets', async () => {
    const email = address('length')
    const invite = await accounts.createInvite({ email, workspaceId })
    const seven = '🔑'.repeat(7)
    const eight = seven + 'A'
    await expect(accounts.acceptInvite(invite!.token, seven)).rejects.toMatchObject({ code: 'INVALID_PASSWORD' })
    const user = await accounts.acceptInvite(invite!.token, eight)
    expect(user).not.toBeNull()
    expect(await accounts.authenticatePassword(email, eight)).toMatchObject(user!)

    const reset = await accounts.createReset(email)
    await expect(accounts.resetPassword(reset!.token, '1234567')).rejects.toMatchObject({ code: 'INVALID_PASSWORD' })
    expect(await accounts.resetPassword(reset!.token, '12345678')).toEqual(user)
    expect(await accounts.authenticatePassword(email, '12345678')).toMatchObject(user!)
  })

  it('accepts an invitation once and checks a normalized verified email and password', async () => {
    const invite = await accounts.createInvite({ email: ` ${address('Engineer').toUpperCase()} `, workspaceId, displayName: 'Engineer' })
    expect(invite?.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(await accounts.authenticatePassword(address('engineer'), verifiedPassword)).toBeNull()
    await expect(accounts.acceptInvite(invite!.token, 'short')).rejects.toMatchObject({ code: 'INVALID_PASSWORD' })

    const user = await accounts.acceptInvite(invite!.token, verifiedPassword)
    expect(user?.userId).toBeTruthy()
    expect(await accounts.acceptInvite(invite!.token, verifiedPassword)).toBeNull()
    expect(await accounts.authenticatePassword(address('ENGINEER'), 'a separate bad password')).toBeNull()
    expect(await accounts.authenticatePassword(address('ENGINEER'), verifiedPassword)).toEqual({ userId: user!.userId, version: 1, authVersion: 1 })
    expect(await accounts.activeUser(user!.userId)).toEqual({ id: user!.userId, displayName: 'Engineer', authVersion: 1 })
    expect(await accounts.hasLocalPassword(user!.userId)).toBe(true)
    expect(await accounts.workspaces(user!.userId)).toEqual([{ id: workspaceId, name: 'Engineering' }])
    expect(await accounts.hasWorkspace(user!.userId, randomUUID())).toBe(false)
    const [stored] = await database.transaction((tx) => tx.rows<{ password_hash: string; email: string; verified_at: Date }>(
      'SELECT password_hash, email, verified_at FROM local_credentials WHERE user_id = $1', [user!.userId],
    ))
    expect(stored).toMatchObject({ email: address('engineer'), verified_at: expect.any(Date) })
    expect(stored?.password_hash).toMatch(/^\$argon2id\$/)
  })

  it('accepts only one concurrent invitation per address and avoids orphan users', async () => {
    const email = address('parallel')
    const displayName = `Parallel Invite Test ${workspaceId}`
    const invites = await Promise.all([
      accounts.createInvite({ email, workspaceId, displayName }),
      accounts.createInvite({ email, workspaceId, displayName }),
    ])
    expect(invites[0]).not.toBeNull()
    expect(invites[1]).not.toBeNull()
    const claims = await Promise.all(invites.map((invite) => accounts.acceptInvite(invite!.token, verifiedPassword)))
    expect(claims.filter(Boolean)).toHaveLength(1)
    const rows = await database.transaction((tx) => tx.rows('SELECT user_id AS id FROM users WHERE display_name = $1', [displayName]))
    expect(rows).toHaveLength(1)
  })

  it('accepts only one concurrent invitation for the same display name across workspaces', async () => {
    const otherWorkspace = randomUUID()
    await database.transaction(tx => tx.run('INSERT INTO workspaces (workspace_id) VALUES ($1)', [otherWorkspace]))
    const displayName = `Shared name ${workspaceId}`
    const emails = [address('shared-one'), address('shared-two')]
    const invites = await Promise.all([workspaceId, otherWorkspace].map((target, index) =>
      accounts.createInvite({ email: emails[index]!, workspaceId: target, displayName })))
    expect(invites.every(Boolean)).toBe(true)

    const accepted = await Promise.all(invites.map(invite => accounts.acceptInvite(invite!.token, verifiedPassword)))
    expect(accepted.filter(Boolean)).toHaveLength(1)
    const rejectedEmail = emails[accepted.indexOf(null)]!
    expect(await accounts.authenticatePassword(rejectedEmail, verifiedPassword)).toBeNull()
    expect(await accounts.createInvite({ email: rejectedEmail, workspaceId: otherWorkspace, displayName })).toBeNull()
    const [user] = await database.transaction(tx => tx.rows(
      'SELECT user_id FROM users WHERE display_name = $1', [displayName]))
    expect(user?.user_id).toBe(accepted.find(Boolean)?.userId)
  })

  it('binds a pre-existing user ID when an operator explicitly requests it', async () => {
    const userId = randomUUID()
    await database.transaction((tx) => tx.rows('INSERT INTO users (user_id, display_name) VALUES ($1, $2)', [userId, 'Existing Member']))
    const invite = await accounts.createInvite({ email: address('existing'), workspaceId, userId })
    expect(await accounts.acceptInvite(invite!.token, verifiedPassword)).toEqual({ userId })
    expect(await accounts.activeUser(userId)).toEqual({ id: userId, displayName: 'Existing Member', authVersion: 1 })
  })

  it('provisions a private personal project when an invitation creates the workspace membership', async () => {
    const { userId } = await onboard(address('personal-project'))
    const rows = await database.transaction(tx => tx.rows(`
      SELECT p.name, m.role, m.active FROM projects p
      JOIN project_memberships m ON (m.workspace_id, m.project_id) = (p.workspace_id, p.project_id)
      WHERE p.workspace_id = $1 AND p.personal_owner_id = $2 AND m.user_id = $2
    `, [workspaceId, userId]))
    expect(rows).toEqual([{ name: '个人聊天', role: 'owner', active: true }])
  })

  it('rotates a password once, invalidating old password proof and other outstanding reset links', async () => {
    const user = await onboard(address('reset'))
    const first = await accounts.createReset(address('RESET'))
    const second = await accounts.createReset(address('reset'))
    const attempts = await Promise.all([first, second].map((reset) => accounts.resetPassword(reset!.token, resetPassword)))
    expect(attempts.filter(Boolean)).toEqual([user])
    expect(await accounts.authenticatePassword(address('reset'), verifiedPassword)).toBeNull()
    expect(await accounts.authenticatePassword(address('reset'), resetPassword)).toEqual({ ...user, version: 2, authVersion: 2 })
    expect(await accounts.activeUser(user.userId)).toMatchObject({ authVersion: 2 })
    expect(await accounts.passwordVersionMatches(user.userId, 1)).toBe(false)
    expect(await accounts.verifyUserPassword(user.userId, resetPassword)).toBe(true)
  })

  it('requires deliberate OIDC binding and forbids transfer or unauthorized admission', async () => {
    const user = await onboard(address('alice'))
    const other = await onboard(address('bob'))
    const identity = { issuer, subject: address('alice') }
    expect(await accounts.resolveExternalIdentity(identity)).toBeNull()
    expect(await accounts.bindExternalIdentity({ ...identity, userId: user.userId })).toBe(true)
    expect(await accounts.bindExternalIdentity({ ...identity, userId: user.userId })).toBe(true)
    expect(await accounts.bindExternalIdentity({ ...identity, userId: other.userId })).toBe(false)
    expect(await accounts.resolveExternalIdentity(identity)).toEqual({ ...user, authVersion: 1 })
    expect(await accounts.resolveExternalIdentity({ ...identity, issuer: `${issuer}/other` })).toBeNull()

    const oversized = { ...identity, issuer: '界'.repeat(700) }
    expect(await accounts.bindExternalIdentity({ ...oversized, userId: user.userId })).toBe(false)
    expect(await accounts.resolveExternalIdentity(oversized)).toBeNull()

    const reset = await accounts.createReset(address('alice'))
    expect(await accounts.setUserActive(randomUUID(), false)).toBe(false)
    expect(await accounts.setUserActive(user.userId, false)).toBe(true)
    expect(await accounts.setUserActive(user.userId, false)).toBe(true)
    expect(await accounts.activeUser(user.userId)).toBeNull()
    expect(await accounts.hasWorkspace(user.userId, workspaceId)).toBe(false)
    expect(await accounts.workspaces(user.userId)).toEqual([])
    expect(await accounts.resolveExternalIdentity(identity)).toBeNull()
    expect(await accounts.authenticatePassword(address('alice'), verifiedPassword)).toBeNull()
    expect(await accounts.setUserActive(user.userId, true)).toBe(true)
    expect(await accounts.resetPassword(reset!.token, resetPassword)).toBeNull()
    expect(await accounts.resolveExternalIdentity(identity)).toEqual({ ...user, authVersion: 3 })
    expect(await accounts.bindExternalIdentity({ ...identity, subject: 'new-subject', userId: user.userId, authVersion: 1 })).toBe(false)
    expect(await accounts.bindExternalIdentity({ ...identity, subject: 'new-subject', userId: user.userId, authVersion: 3 })).toBe(true)
  })

  it('rejects an expired grant without creating an account', async () => {
    let now = new Date('2026-01-01T00:00:00Z')
    const expiring = createDatabaseAccounts(database, { now: () => now })
    const grant = await expiring.createInvite({ email: address('expired'), workspaceId })
    now = grant!.expiresAt
    expect(await expiring.acceptInvite(grant!.token, verifiedPassword)).toBeNull()
    expect(await accounts.authenticatePassword(address('expired'), verifiedPassword)).toBeNull()
  })
})
