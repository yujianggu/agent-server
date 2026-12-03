import { decodeInt64 } from './portable-sql.js'
import { PGlite, types } from '@electric-sql/pglite'
import { Pool } from 'pg'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Database } from './database.js'

export function openPostgresConnection(databaseUrl: string): Database {
  const pool = new Pool({ connectionString: databaseUrl })
  return {
    async transaction(use) {
      const client = await pool.connect()
      let discard = false
      try {
        await client.query('BEGIN')
        const result = await use({
          engine: 'postgres',
          async run(sql, values) {
            return (await client.query(sql, values)).rowCount ?? 0
          },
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

export async function openPgliteConnection(dataDir?: string): Promise<Database> {
  if (dataDir) await mkdir(dirname(dataDir), { recursive: true })
  const database = new PGlite({ dataDir, parsers: { [types.INT8]: decodeInt64 } })
  return {
    transaction(use) {
      return database.transaction((tx) => use({
        engine: 'postgres',
        async run(sql, values) {
          return (await tx.query(sql, values)).affectedRows ?? 0
        },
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
