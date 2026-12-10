import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { createDatabaseAccounts } from '../src/adapters/persistence/auth-accounts.js'
import { ConversationQueries } from '../src/adapters/persistence/conversations.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { usernameFromDisplayName } from '../src/modules/auth/username.js'

test('normalizes display names only when they fit the account-name format', () => {
  expect(usernameFromDisplayName('  Yu.Wu-Jian_8  ')).toBe('yu.wu-jian_8')
  expect(usernameFromDisplayName('A'.repeat(64))).toBe('a'.repeat(64))
  for (const name of ['成员', 'a b', '', '.hidden', 'a'.repeat(65)]) {
    expect(usernameFromDisplayName(name)).toBeNull()
  }
})

test('preserves account names across repeated provisioning, case collisions and later display-name changes', async t => {
  const db = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  t.onTestFinished(() => db.close())
  const workspaceId = randomUUID()
  const actor = { workspaceId, userId: randomUUID() }
  const queries = new ConversationQueries(db)
  await queries.ensureLocalActor(actor)
  const nameOf = async (id: string) => {
    const [row] = await db.transaction(tx => tx.rows<{ username: string }>('SELECT username FROM users WHERE user_id = $1', [id]))
    return row?.username
  }
  expect(await nameOf(actor.userId)).toBe(actor.userId)
  await db.transaction(tx => tx.run('UPDATE users SET display_name = $2 WHERE user_id = $1', [actor.userId, 'Renamed ' + workspaceId]))
  await queries.ensureLocalActor(actor)
  expect(await nameOf(actor.userId)).toBe(actor.userId)

  const accounts = createDatabaseAccounts(db)
  const base = 'TeAm-' + workspaceId
  const invites = await Promise.all([base, base.toLowerCase(), '成员-' + workspaceId].map((displayName, index) =>
    accounts.createInvite({ email: index + workspaceId + '@example.test', workspaceId, displayName })))
  const users = await Promise.all(invites.map(invite => accounts.acceptInvite(invite!.token, 'local-password-example')))
  const names = await Promise.all(users.map(user => nameOf(user!.userId)))
  expect(names.slice(0, 2)).toContain(base.toLowerCase())
  expect(names.filter(name => name?.startsWith('user_'))).toHaveLength(2)
  expect(new Set(names).size).toBe(3)

  const occupied = randomUUID()
  await db.transaction(tx => tx.run('UPDATE users SET display_name = $2 WHERE user_id = $1', [actor.userId, occupied]))
  await expect(queries.ensureLocalActor({ workspaceId, userId: occupied })).rejects.toThrow(/display name/)
  expect(await nameOf(occupied)).toBeUndefined()
})
