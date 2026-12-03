import { PGlite } from '@electric-sql/pglite'
import { Pool } from 'pg'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { initialSchema, libraryChatSchema, projectManagementSchema } from './schema.js'
import { authSchema } from './auth-schema.js'
import { tasksSchema } from './tasks-schema.js'
import { librarySchema } from './library-schema.js'
import { feishuOAuthSchema } from '../library-auth/schema.js'
import { projectLibrarySchema } from './project-library-schema.js'
import { migrateProjectDirectoryNames, projectDirectoryNamesSchema } from './project-directory-names.js'
import { backfillExpertCategoryAssignments } from './expert-categories.js'
import { expertCategoryLifecycleSchema, expertFoldersSchemaMigration, expertPinsSchemaMigration, expertSchemaMigration } from './expert-schema.js'
import { businessSystemSchemaMigration } from './business-system-schema.js'

export interface Transaction {
  rows<T extends Record<string, unknown>>(sql: string, values?: unknown[]): Promise<T[]>
  exec(sql: string): Promise<void>
}

export interface Database {
  transaction<T>(query: (tx: Transaction) => Promise<T>): Promise<T>
  close(): Promise<void>
}

export interface DatabaseOptions {
  databaseUrl?: string
  dataDir?: string
}

function serverDatabase(databaseUrl: string): Database {
  const pool = new Pool({ connectionString: databaseUrl })
  return {
    async transaction(use) {
      const client = await pool.connect()
      let discard = false
      try {
        await client.query('BEGIN')
        const result = await use({
          async rows(sql, values) {
            return (await client.query(sql, values)).rows
          },
          async exec(sql) {
            await client.query(sql)
          },
        })
        await client.query('COMMIT')
        return result
      } catch (error) {
        try {
          await client.query('ROLLBACK')
        } catch {
          discard = true
        }
        throw error
      } finally {
        client.release(discard)
      }
    },
    async close() {
      await pool.end()
    },
  }
}

async function localDatabase(dataDir?: string): Promise<Database> {
  if (dataDir) await mkdir(dirname(dataDir), { recursive: true })
  const database = new PGlite(dataDir)
  return {
    transaction(use) {
      return database.transaction((tx) => use({
        async rows<T extends Record<string, unknown>>(sql: string, values?: unknown[]) {
          return (await tx.query<T>(sql, values)).rows
        },
        async exec(sql) {
          await tx.exec(sql)
        },
      }))
    },
    async close() {
      await database.close()
    },
  }
}

export async function openDatabase(options: DatabaseOptions): Promise<Database> {
  const database = options.databaseUrl
    ? serverDatabase(options.databaseUrl)
    : await localDatabase(options.dataDir)
  try {
    await database.transaction(async (tx) => {
      if (options.databaseUrl) await tx.exec('SELECT pg_advisory_xact_lock(632819477)')
      await tx.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY)')
      const applied = await tx.rows<{ version: number }>('SELECT version FROM schema_migrations')
      const migrations = [
        [1, initialSchema], [2, projectManagementSchema], [3, authSchema], [5, tasksSchema],
        [6, librarySchema], [7, libraryChatSchema], [8, feishuOAuthSchema],
        [9, projectLibrarySchema], [10, projectDirectoryNamesSchema], [11, migrateProjectDirectoryNames],
        [12, 'ALTER TABLE projects ADD COLUMN removed_at timestamptz(3)'],
        [13, expertSchemaMigration], [14, businessSystemSchemaMigration],
        [15, expertPinsSchemaMigration],
        [16, expertFoldersSchemaMigration],
        [17, async (tx: Transaction) => {
          await tx.exec(expertCategoryLifecycleSchema)
          await backfillExpertCategoryAssignments(tx)
        }],
      ] as const
      for (const [version, migration] of migrations) {
        if (applied.some((entry) => entry.version === version)) continue
        if (typeof migration === 'string') await tx.exec(migration)
        else await migration(tx)
        await tx.rows('INSERT INTO schema_migrations (version) VALUES ($1)', [version])
      }
    })
    return database
  } catch (error) {
    await database.close()
    throw error
  }
}
