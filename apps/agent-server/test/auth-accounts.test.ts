import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabaseAccounts } from '../src/adapters/persistence/auth-accounts.js'
import { openDatabase, type Database } from '../src/adapters/persistence/database.js'

const workspaceId = randomUUID()
const verifiedPassword = 'correct horse battery staple'
const resetPassword = 'a separate memorable password'
const issuer = `https://identity.example.test/${workspaceId}`
const primary = { providerCode: 'company-' + workspaceId, displayName: 'Company', issuer, adapterType: 'oidc' as const }
const secondary = { ...primary, providerCode: 'partner-' + workspaceId, displayName: 'Partner', issuer: issuer + '/partner' }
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
    expect(await accounts.activeUser(user!.userId)).toEqual({ id: user!.userId, username: 'engineer', avatarKey: null, displayName: 'Engineer', authVersion: 1, platformRole: 'member' })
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
    expect(await accounts.activeUser(userId)).toMatchObject({ id: userId, displayName: 'Existing Member', authVersion: 1, platformRole: 'member' })
  })

  it('provisions a private personal project when an invitation creates the workspace membership', async () => {
    const { userId } = await onboard(address('personal-project'))
    const rows = await database.transaction(tx => tx.rows(`
      SELECT p.name, p.owner_user_id, w.active FROM projects p
      JOIN workspace_memberships w ON (w.workspace_id, w.user_id) = (p.workspace_id, p.owner_user_id)
      WHERE p.workspace_id = $1 AND p.personal_owner_id = $2
    `, [workspaceId, userId]))
    expect(rows).toEqual([{ name: '个人聊天', owner_user_id: userId, active: true }])
  })

  it('checks platform authority and preserves one enabled administrator across concurrent changes', async () => {
    const first = (await onboard(address('first-admin'))).userId
    const second = (await onboard(address('second-admin'))).userId
    await expect(accounts.setPlatformRole(first, 'admin', second)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await accounts.setPlatformRole(first, 'admin')).toBe(true)
    expect(await accounts.isPlatformAdmin(first)).toBe(true)
    expect(await accounts.setPlatformRole(first, 'member', first)).toBe(false)
    expect(await accounts.setUserActive(first, false, first)).toBe(false)
    await expect(accounts.setUserActive(first, true, second)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await accounts.setPlatformRole(second, 'admin', first)).toBe(true)
    const changes = await Promise.all([
      accounts.setUserActive(first, false),
      accounts.setPlatformRole(second, 'member'),
    ])
    expect(changes.filter(Boolean)).toHaveLength(1)
    const admins = await Promise.all([accounts.isPlatformAdmin(first), accounts.isPlatformAdmin(second)])
    expect(admins.filter(Boolean)).toHaveLength(1)
    expect(await accounts.setPlatformRole(randomUUID(), 'admin')).toBe(false)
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
    await accounts.syncIdentityProviders([primary])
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

  it('claims migrated issuers, keeps subjects scoped and allows only an owner to unlink', async () => {
    const user = await onboard(address('channels'))
    const other = await onboard(address('channels-other'))
    const subject = '42'
    await database.transaction(tx => tx.run(`
      INSERT INTO auth_identity_providers (provider_code, display_name, issuer, adapter_type, enabled)
      VALUES ('migrated-42', 'Migrated', $1, 'oidc', false)`, [secondary.issuer]))
    await accounts.syncIdentityProviders([primary, secondary])
    for (const provider of [primary, secondary]) {
      expect(await accounts.bindExternalIdentity({ ...user, issuer: provider.issuer, subject })).toBe(true)
    }
    const bindings = await accounts.listExternalIdentities(user.userId)
    expect(bindings).toEqual([primary, secondary].map(({ providerCode, displayName }) =>
      ({ providerCode, displayName, subject, id: expect.stringMatching(/^\d+$/) })))
    const id = bindings[0]!.id
    expect(await accounts.unbindExternalIdentity({ ...user, authVersion: 1, id: '9999999999999999999' })).toBe(false)
    expect(await accounts.unbindExternalIdentity({ ...other, authVersion: 1, id })).toBe(false)
    expect(await accounts.unbindExternalIdentity({ ...user, authVersion: 2, id })).toBe(false)
    expect(await accounts.unbindExternalIdentity({ ...user, authVersion: 1, id })).toBe(true)
    expect(await accounts.resolveExternalIdentity({ issuer, subject })).toBeNull()
    await accounts.syncIdentityProviders([primary])
    expect(await accounts.resolveExternalIdentity({ issuer: secondary.issuer, subject })).toBeNull()
    expect(await accounts.bindExternalIdentity({ ...other, issuer: secondary.issuer, subject: '43' })).toBe(false)
    await accounts.syncIdentityProviders([primary, secondary])
    await accounts.syncIdentityProviders([primary], { disableMissing: false })
    expect(await accounts.resolveExternalIdentity({ issuer: secondary.issuer, subject })).toMatchObject(user)
    await expect(accounts.syncIdentityProviders([{ ...primary, issuer: secondary.issuer }])).rejects.toThrow()
    await expect(accounts.syncIdentityProviders([{ ...primary, issuer: issuer + '/renamed' }])).rejects.toThrow(/issuer.*cannot change/i)
    await expect(accounts.syncIdentityProviders([primary, primary])).rejects.toThrow(/duplicate/i)
  })

  it('retains a login method across unbind, concurrent unbinds and provider removal', async () => {
    const userId = randomUUID()
    await database.transaction(tx => tx.run('INSERT INTO users (user_id, display_name) VALUES ($1, $2)', [userId, userId]))
    await accounts.syncIdentityProviders([primary, secondary])
    for (const provider of [primary, secondary]) {
      expect(await accounts.bindExternalIdentity({ userId, issuer: provider.issuer, subject: userId })).toBe(true)
    }
    const links = await accounts.listExternalIdentities(userId)
    const removed = await Promise.all(links.map(({ id }) => accounts.unbindExternalIdentity({ userId, authVersion: 1, id })))
    expect(removed.filter(Boolean)).toHaveLength(1)
    const [last] = await accounts.listExternalIdentities(userId)
    expect(await accounts.unbindExternalIdentity({ userId, authVersion: 1, id: last!.id })).toBe(false)
    await expect(accounts.syncIdentityProviders([])).rejects.toThrow(/restore.*login method/i)
    const remaining = last!.providerCode === primary.providerCode ? primary : secondary
    expect(await accounts.resolveExternalIdentity({ issuer: remaining.issuer, subject: userId })).toMatchObject({ userId })
    await database.transaction(tx => tx.run('DELETE FROM external_identities WHERE user_id = $1', [userId]))
  })

  it('keeps managed provider settings authoritative when an operator uses stale CLI settings', async () => {
    await accounts.syncIdentityProviders([primary, secondary])
    await accounts.syncIdentityProviders([primary])
    const stale = { ...secondary, displayName: 'Stale local name' }
    await expect(accounts.syncIdentityProviders([stale], { disableMissing: false })).rejects.toThrow(/service configuration/i)
    await accounts.syncIdentityProviders([{ ...primary, displayName: 'Stale local name' }], { disableMissing: false })
    const read = (issuer: string) => database.transaction(tx => tx.rows(
      'SELECT display_name, enabled FROM auth_identity_providers WHERE issuer = $1', [issuer]))
    expect(await read(secondary.issuer)).toEqual([{ display_name: secondary.displayName, enabled: false }])
    expect(await read(primary.issuer)).toEqual([{ display_name: primary.displayName, enabled: true }])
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
