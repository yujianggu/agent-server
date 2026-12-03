import { isBuiltin } from 'node:module'
import { expect, test } from 'vitest'
import { renderDatabaseSchema } from '../schema/index.mjs'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'

test('rejects a narrower primary key or one that cannot generate IDs when reopening PostgreSQL', async t => {
  const db = await openPgliteConnection()
  t.onTestFinished(() => db.close())
  await initialize(db, 'postgres')
  await initialize(db, 'postgres')
  await db.transaction(tx => tx.exec('ALTER TABLE users ALTER COLUMN id TYPE INTEGER'))
  await expect(initialize(db, 'postgres')).rejects.toThrow(/generated signed bigint users.id/)
  await db.transaction(tx => tx.exec('ALTER TABLE users ALTER COLUMN id TYPE BIGINT, ALTER COLUMN id DROP IDENTITY'))
  await expect(initialize(db, 'postgres')).rejects.toThrow(/generated signed bigint users.id/)
})

test.skipIf(!isBuiltin('node:sqlite'))('requires the SQLite primary key to alias the generated 64-bit rowid', async t => {
  const db = await openSqliteConnection(':memory:')
  t.onTestFinished(() => db.close())
  const ddl = renderDatabaseSchema('sqlite')
    .replace('BEGIN;', '').replace('COMMIT;', '')
    .replace('"id" INTEGER PRIMARY KEY', '"id" INTEGER PRIMARY KEY DESC')
  await db.transaction(tx => tx.exec(ddl))
  await expect(initialize(db, 'sqlite')).rejects.toThrow(/generated signed bigint/)
})
