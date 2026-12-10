import { decodeInt64 } from './portable-sql.js'
import { PGlite, types } from '@electric-sql/pglite'
import { Pool, types as pgTypes } from 'pg'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Database } from './database.js'

function parseUtcTimestamp(value: string): Date {
  return new Date(value.replace(' ', 'T') + 'Z')
}

function postgresValues(values?: unknown[]) {
  return values?.map(value => value instanceof Date ? value.toISOString() : value)
}

export function openPostgresConnection(databaseUrl: string): Database {
  const pool = new Pool({
    connectionString: databaseUrl,
    types: {
      getTypeParser(oid, format) {
        if (oid === types.TIMESTAMP && format !== 'binary') return parseUtcTimestamp
        return pgTypes.getTypeParser(oid, format)
      },
    },
  })
  return {
    async transaction(use) {
      const client = await pool.connect()
      let discard = false
      try {
        await client.query('BEGIN')
        const result = await use({
          engine: 'postgres',
          async run(sql, values) {
            return (await client.query(sql, postgresValues(values))).rowCount ?? 0
          },
          async rows(sql, values) {
            return (await client.query(sql, postgresValues(values))).rows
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
  const database = new PGlite({
    dataDir,
    parsers: { [types.INT8]: decodeInt64, [types.TIMESTAMP]: parseUtcTimestamp },
  })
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
