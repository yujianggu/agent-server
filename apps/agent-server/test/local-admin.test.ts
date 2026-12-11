import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { bootstrapLocalAdmin, createDatabaseAccounts } from '../src/adapters/persistence/auth-accounts.js'
import { openDatabase } from '../src/adapters/persistence/database.js'

const email = 'admin@example.test'

describe.each([
  { engine: 'PGlite', databaseUrl: undefined },
  { engine: 'SQLite', databaseUrl: 'sqlite::memory:' },
])('local admin initialization on $engine', ({ databaseUrl }) => {
  it('issues one invite for the new administrator and preserves the chosen password on restart', async t => {
    const db = await openDatabase({ databaseUrl })
    t.onTestFinished(() => db.close())
    const accounts = createDatabaseAccounts(db)
    const old = await accounts.createInvite({ email, displayName: 'Ordinary user' })
    const writeInvite = vi.fn(async (_grant: { token: string }) => {})
    const created = await Promise.all([bootstrapLocalAdmin(db, writeInvite), bootstrapLocalAdmin(db, writeInvite)])
    expect(created.filter(Boolean)).toHaveLength(1)
    expect(writeInvite).toHaveBeenCalledTimes(1)
    const { token } = writeInvite.mock.calls[0]![0]
    const password = randomUUID()
    expect(await accounts.acceptInvite(old!.token, password)).toBeNull()
    expect(await accounts.authenticatePassword('admin', password)).toBeNull()

    const account = await accounts.acceptInvite(token, password)
    expect(account).toBeTruthy()
    expect(await accounts.activeUser(account!.userId)).toMatchObject({ username: 'admin', displayName: 'admin', platformRole: 'admin' })
    expect(await accounts.acceptInvite(token, randomUUID())).toBeNull()
    expect(await bootstrapLocalAdmin(db, writeInvite)).toBe(false)
    for (const identifier of [email, 'admin']) {
      expect(await accounts.authenticatePassword(identifier, password)).toMatchObject(account!)
    }
  })

  it('leaves an existing ordinary account intact even when it uses the default admin name and email', async t => {
    const db = await openDatabase({ databaseUrl })
    t.onTestFinished(() => db.close())
    const accounts = createDatabaseAccounts(db)
    const invite = await accounts.createInvite({ email, displayName: 'admin' })
    const account = await accounts.acceptInvite(invite!.token, randomUUID())
    const writeInvite = vi.fn(async () => {})
    expect(await bootstrapLocalAdmin(db, writeInvite)).toBe(false)
    expect(writeInvite).not.toHaveBeenCalled()
    expect(await accounts.activeUser(account!.userId)).toMatchObject({ username: 'admin', platformRole: 'member' })
  })

  it('rolls back the account and token if the host cannot save the setup link', async t => {
    const db = await openDatabase({ databaseUrl })
    t.onTestFinished(() => db.close())
    const unavailable = () => Promise.reject(new Error('private directory unavailable'))
    await expect(bootstrapLocalAdmin(db, unavailable)).rejects.toThrow('private directory unavailable')
    expect(await db.transaction(tx => tx.rows('SELECT id FROM users'))).toEqual([])
    expect(await db.transaction(tx => tx.rows('SELECT id FROM auth_account_tokens'))).toEqual([])
    expect(await bootstrapLocalAdmin(db, async () => {})).toBe(true)
  })
})
