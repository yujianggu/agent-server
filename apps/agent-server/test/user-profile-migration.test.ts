import { expect, test } from 'vitest'
import { schemaStatementsV57 } from '../schema/index.mjs'
import type { Transaction } from '../src/adapters/persistence/database.js'
import { migrateUserProfiles } from '../src/adapters/persistence/migrate-user-profiles.js'
import { initializeLegacySchemaToV59 as initialize } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'

for (const engine of ['postgres', 'sqlite'] as const) {
  test('migrates v57 user profiles and keeps identity, audit, and membership on ' + engine, async t => {
    const db = engine === 'postgres' ? await openPgliteConnection() : await openSqliteConnection(':memory:')
    t.onTestFinished(() => db.close())
    await db.transaction(async tx => {
      await tx.exec(schemaStatementsV57(engine).join('\n'))
      await tx.exec(`INSERT INTO users (user_id, display_name, updated_by_user_id) VALUES
        ('one', 'Amy', 'system'), ('two', 'AMY', 'system'), ('three', '测试', 'system'), ('four', 'user_3', 'system')`)
      await tx.exec("INSERT INTO local_credentials (user_id, email, password_hash) VALUES ('one', 'yuwujian@lixiang.com', 'fixture')")
      await tx.exec("INSERT INTO workspaces (workspace_id, name) VALUES ('w', 'Test')")
      await tx.exec("INSERT INTO workspace_memberships (user_id, workspace_id) VALUES ('one', 'w')")
    })
    const old = () => db.transaction(tx => tx.rows('SELECT id, user_id, display_name, auth_version, active, created_at, updated_at, updated_by_user_id FROM users ORDER BY id'))
    const before = await old()
    await initialize(db, engine)
    await initialize(db, engine)
    expect(await old()).toEqual(before)
    expect(await db.transaction(tx => tx.rows('SELECT username, platform_role, avatar_key, last_login_at FROM users ORDER BY id'))).toEqual(
      [['amy','admin'], ['user_2','member'], ['user_3_1','member'], ['user_3','member']].map(([username,platform_role]) =>
        ({username, platform_role, avatar_key: null, last_login_at: null})))
    expect(await db.transaction(tx => tx.rows('SELECT user_id FROM workspace_memberships'))).toEqual([{user_id: 'one'}])
    for (const [column,value] of [['username','amy'],['username','MixedCase'],['platform_role','owner'],['avatar_key','a'.repeat(513)], ['display_name','长'.repeat(256)]]) {
      await expect(db.transaction(tx => tx.run('UPDATE users SET ' + column + ' = $1 WHERE user_id = $2', [value, 'two']))).rejects.toThrow()
    }
    // Keep standalone legacy inserts valid while requiring a unique account name for every row.
    await db.transaction(tx => tx.exec("INSERT INTO users (user_id, display_name) VALUES ('five','F'), ('six','G')"))
    const defaults = await db.transaction(tx => tx.rows<{username:string}>('SELECT username FROM users WHERE id > 4'))
    expect(new Set(defaults.map(({username}) => username)).size).toBe(2)
    expect(defaults[0]?.username).toMatch(/^user_[a-z0-9-]+$/)
  })
}

test('retains v57 data and reports an oversized legacy display name', async t => {
  const db = await openSqliteConnection(':memory:')
  t.onTestFinished(() => db.close())
  await db.transaction(async tx => {
    await tx.exec(schemaStatementsV57('sqlite').join('\n'))
    await tx.run('INSERT INTO users (user_id, display_name) VALUES ($1, $2)', ['one', '长'.repeat(256)])
  })
  await expect(initialize(db, 'sqlite')).rejects.toThrow(/shorten display names/)
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{version: 57}])
  expect(await db.transaction(tx => tx.rows('SELECT display_name FROM users'))).toEqual([{display_name: '长'.repeat(256)}])
})

test('resumes both MySQL DDL checkpoints without applying a completed role backfill twice', async () => {
  let state: 'new' | 'nullable' | 'done' = 'new'
  const changes: unknown[][] = []
  const tx: Transaction = {
    engine: 'mysql',
    async rows<T>(sql: string) {
      const rows = sql.includes('information_schema')
        ? state === 'new' ? [] : [{ nullable: state === 'nullable' ? 'YES' : 'NO' }]
        : [{ id: 1, display_name: '成员', verified_email: null }]
      return rows as T[]
    },
    async exec(sql) {
      if (sql.includes('ADD COLUMN username')) {
        expect(state).toBe('new')
        state = 'nullable'
        throw new Error('simulated lost connection after DDL commit')
      }
      expect(sql).toMatch(/MODIFY COLUMN username/)
      expect(state).toBe('nullable')
      state = 'done'
      throw new Error('simulated lost connection after DDL commit')
    },
    async run(_sql, params) { changes.push(params!); return 1 },
  }
  await expect(migrateUserProfiles(tx, 'mysql')).rejects.toThrow(/lost connection/)
  await expect(migrateUserProfiles(tx, 'mysql')).rejects.toThrow(/lost connection/)
  await migrateUserProfiles(tx, 'mysql')
  expect(changes).toEqual([[1, 'user_1', 'member']])
})
