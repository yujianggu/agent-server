import { createPool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise'
import type { Database, Transaction } from './database.js'
import { constraintError, decodeRow, prepareSql } from './portable-sql.js'

function normalize(error: unknown) {
  if (!(error instanceof Error) || !('errno' in error)) return error
  if (error.errno === 1062) return constraintError(error, '23505')
  if (error.errno === 1452 || error.errno === 1451) return constraintError(error, '23503')
  if (error.errno === 3819) return constraintError(error, '23514')
  if (error.errno === 1048) return constraintError(error, '23502')
  return error
}

function transactionApi(client: PoolConnection): Transaction {
  async function execute(source: string, values?: unknown[]) {
    const { sql, params, ignoreDuplicate, guardedUpsert } = prepareSql('mysql', source, values)
    try {
      const [result] = await client.execute<ResultSetHeader | RowDataPacket[]>(sql, params)
      return Array.isArray(result) ? { rows: result, count: result.length } : { rows: [], count: result.affectedRows }
    } catch (error) {
      // Unlike INSERT IGNORE, this cannot hide FK, size, or check errors.
      if (ignoreDuplicate && error instanceof Error && 'errno' in error && error.errno === 1062) {
        return { rows: [], count: 0 }
      }
      if (guardedUpsert && error instanceof Error && 'errno' in error && error.errno === 1242) {
        throw constraintError(error, '23505')
      }
      throw normalize(error)
    }
  }
  return {
    engine: 'mysql',
    async rows<T extends Record<string, unknown>>(sql: string, values?: unknown[]) {
      return (await execute(sql, values)).rows.map(row => decodeRow<T>(row))
    },
    async run(sql, values) { return (await execute(sql, values)).count },
    async exec(sql) { await client.query(sql) },
  }
}

function mysqlPool(url: URL) {
  if ([...url.searchParams].some(([key, value]) => key !== 'ssl' || value !== 'true')) {
    throw new Error('Unsupported MySQL URL options. Use ?ssl=true to require verified TLS.')
  }
  return createPool({
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port ? Number(url.port) : 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    ssl: url.searchParams.has('ssl') ? { rejectUnauthorized: true, verifyIdentity: true } : undefined,
    charset: 'utf8mb4',
    timezone: 'Z',
    jsonStrings: true,
    supportBigNumbers: true,
    multipleStatements: false,
    maxPreparedStatements: 512,
  })
}

export async function openMysqlConnection(url: string): Promise<Database> {
  const pool = mysqlPool(new URL(url))
  return {
    async transaction(use) {
      const client = await pool.getConnection()
      try {
        await client.execute(`SET time_zone = '+00:00', transaction_isolation = 'READ-COMMITTED',
          sql_mode = CONCAT_WS(',', @@global.sql_mode, 'ANSI_QUOTES', 'STRICT_ALL_TABLES')`)
        await client.beginTransaction()
        const result = await use(transactionApi(client))
        await client.commit()
        return result
      } catch (error) {
        try { await client.rollback() } catch { client.destroy() }
        throw normalize(error)
      } finally {
        client.release()
      }
    },
    async close() { await pool.end() },
  }
}
