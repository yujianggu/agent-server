import { mkdir, open } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { DatabaseSync } from 'node:sqlite'
import type { Database, Transaction } from './database.js'
import { constraintError, decodeRow, prepareSql } from './portable-sql.js'

function errorNumber(error: unknown) {
  return error instanceof Error && 'errcode' in error ? Number(error.errcode) : -1
}

function normalize(error: unknown) {
  const number = errorNumber(error)
  if (number === 2067 || number === 1555) return constraintError(error, '23505')
  if (number === 787) return constraintError(error, '23503')
  if (number === 275) return constraintError(error, '23514')
  if (number === 1299) return constraintError(error, '23502')
  return error
}

// A blocking busy timeout also blocks the other writer's COMMIT if two
// handles share a Node process. Yield while acquiring the initial write lock.
async function acquire(db: DatabaseSync, sql: string) {
  const deadline = performance.now() + 10_000
  while (true) {
    try { db.exec(sql); return } catch (error) {
      if ((errorNumber(error) & 255) !== 5 || performance.now() >= deadline) throw error
      await sleep(10)
    }
  }
}

function transactionApi(db: DatabaseSync): Transaction {
  return {
    engine: 'sqlite',
    async rows<T extends Record<string, unknown>>(source: string, values?: unknown[]) {
      const { sql, params } = prepareSql('sqlite', source, values)
      try {
        const statement = db.prepare(sql)
        statement.setReadBigInts(true)
        return statement.all(...params).map(row => decodeRow<T>(row))
      }
      catch (error) { throw normalize(error) }
    },
    async run(source, values) {
      const { sql, params } = prepareSql('sqlite', source, values)
      try { return Number(db.prepare(sql).run(...params).changes) }
      catch (error) { throw normalize(error) }
    },
    async exec(sql) { db.exec(sql) },
  }
}

async function createFile(filename: string): Promise<boolean> {
  if (filename === ':memory:') return false
  await mkdir(dirname(filename), { recursive: true, mode: 0o700 })
  try {
    const file = await open(filename, 'wx', 0o600)
    await file.close()
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return false
    throw error
  }
}

async function openFile(filename: string) {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number)
  if (major < 22 || major === 22 && minor < 13) throw new Error('SQLite requires Node.js 22.13+')
  const { DatabaseSync } = await import('node:sqlite')
  const fresh = await createFile(filename)
  const db = new DatabaseSync(filename)
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=0')
    if (fresh) await acquire(db, 'PRAGMA journal_mode=WAL')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export async function openSqliteConnection(filename: string): Promise<Database> {
  const db = await openFile(filename)
  let queue = Promise.resolve()
  let closing = false
  function transaction<T>(use: (tx: Transaction) => Promise<T>, schema = false): Promise<T> {
    if (closing) return Promise.reject(new Error('Database is closed'))
    const pending = queue.then(async () => {
      // Rebuilding referenced tables needs enforcement disabled before BEGIN.
      // Validate all references before commit, then restore connection enforcement.
      if (schema) db.exec('PRAGMA foreign_keys=OFF')
      try {
        await acquire(db, 'BEGIN IMMEDIATE')
        try {
          const result = await use(transactionApi(db))
          if (schema && db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Schema foreign key check failed')
          db.exec('COMMIT')
          return result
        } catch (error) {
          db.exec('ROLLBACK')
          throw normalize(error)
        }
      } finally {
        if (schema) db.exec('PRAGMA foreign_keys=ON')
      }
    })
    queue = pending.then(() => {}, () => {})
    return pending
  }
  return {
    transaction,
    schemaTransaction(use) { return transaction(use, true) },
    async close() {
      if (closing) return
      closing = true
      await queue
      db.close()
    },
  }
}
