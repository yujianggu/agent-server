import { isBuiltin } from 'node:module'
import { expect, test } from 'vitest'
import { schemaVersion } from '../schema/index.mjs'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'

const engines = ['postgres', ...(isBuiltin('node:sqlite') ? ['sqlite'] as const : [])] as const

test.each(engines)('current %s startup rejects v59 without changing stored projects', async engine => {
  const db = engine === 'postgres' ? await openPgliteConnection() : await openSqliteConnection(':memory:')
  try {
    await db.transaction(async tx => {
      await tx.exec(`
        CREATE TABLE schema_migrations (version INTEGER NOT NULL);
        INSERT INTO schema_migrations (version) VALUES (59);
        CREATE TABLE projects (project_id TEXT PRIMARY KEY, name TEXT NOT NULL);
        INSERT INTO projects (project_id, name) VALUES ('original-project', 'Original project');
      `)
    })
    await expect(initialize(db, engine)).rejects.toThrow(`Configure a new empty database for schema v${schemaVersion}`)
    expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
    expect(await db.transaction(tx => tx.rows('SELECT project_id, name FROM projects'))).toEqual([
      { project_id: 'original-project', name: 'Original project' },
    ])
  } finally {
    await db.close()
  }
})
