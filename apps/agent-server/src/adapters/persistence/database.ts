import { PGlite } from '@electric-sql/pglite'
import { Pool } from 'pg'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { initialSchema } from './schema.js'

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
      const versions = await tx.rows('SELECT version FROM schema_migrations WHERE version = 1')
      if (versions.length === 0) {
        await tx.exec(initialSchema)
        await tx.exec('INSERT INTO schema_migrations (version) VALUES (1)')
      }
    })
    return database
  } catch (error) {
    await database.close()
    throw error
  }
}
