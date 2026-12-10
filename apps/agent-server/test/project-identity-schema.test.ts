import { isBuiltin } from 'node:module'
import { expect, test } from 'vitest'
import { schemaStatementsV59, schemaVersion } from '../schema/index.mjs'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'

const engines = ['postgres', ...(isBuiltin('node:sqlite') ? ['sqlite'] as const : [])] as const

test.each(engines)('current %s startup rejects v59 without changing stored projects', async engine => {
  const db = engine === 'postgres' ? await openPgliteConnection() : await openSqliteConnection(':memory:')
  try {
    await db.transaction(async tx => {
      await tx.exec(schemaStatementsV59(engine).join('\n'))
      await tx.run('INSERT INTO workspaces (workspace_id) VALUES ($1)', ['legacy'])
      await tx.run('INSERT INTO projects (workspace_id, project_id, name) VALUES ($1, $2, $3)',
        ['legacy', 'original-project', 'Original project'])
    })
    await expect(initialize(db, engine)).rejects.toThrow(`Configure an empty database for schema v${schemaVersion}`)
    expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
    expect(await db.transaction(tx => tx.rows('SELECT project_id, name FROM projects'))).toEqual([
      { project_id: 'original-project', name: 'Original project' },
    ])
  } finally {
    await db.close()
  }
})
