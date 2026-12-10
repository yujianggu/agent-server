import { schemaTables } from '../../../schema/index.mjs'
import { auditUserId } from '../../audit-actor.js'
import { auditInsert } from './audit-insert.js'
import { auditUpdate } from './audit-update.js'
import { tokens, type Token } from './audit-sql.js'
import type { Database, Engine, Transaction } from './database.js'

const tables = new Set(schemaTables.map(table => table.name))
const utcTimestampTables = new Set(schemaTables.filter(table => table.utcTimestamps).map(table => table.name))
const parameter = /^\$\d+$/

// Discard bindings for protected fields that were replaced by audit expressions.
// PostgreSQL needs dense parameter numbers, including when a value is used twice.
function compact(sql: string, values: unknown[]) {
  const binds = tokens(sql).filter(t => parameter.test(t.text))
  const used = new Set(binds.map(t => Number(t.text.slice(1))))
  if (used.size === values.length) return { sql, values }
  const indices = [...used].sort((a, b) => a - b)
  const dense = new Map(indices.map((n, i) => [n, i + 1]))
  let result = ''
  let end = 0
  for (const token of binds) {
    result += sql.slice(end, token.start) + '$' + dense.get(Number(token.text.slice(1)))
    end = token.end
  }
  return { sql: result + sql.slice(end), values: indices.map(n => values[n - 1]) }
}

function validateBindings(parts: Token[], count: number) {
  for (const token of parts) {
    if (!parameter.test(token.text)) continue
    const index = Number(token.text.slice(1))
    if (index < 1 || index > count) throw new RangeError('Missing SQL parameter')
  }
}

// Only trusted, single-statement repository SQL reaches this layer. Unsupported
// write forms fail closed. Schema initialization runs on the underlying connection.
export function prepareAudit(engine: Engine, userId: string, source: string, values: unknown[] = []) {
  if (/^\s*(SELECT|DELETE)\b/i.test(source) && !source.includes(';')) return { sql: source, values }
  const parts = tokens(source)
  const tail = parts.at(-1)
  if (parts.some(t => t.text === ';' && t !== tail)) throw new Error('Expected one SQL statement')
  const verb = parts[0]?.text.toUpperCase()
  if (verb === 'SELECT' || verb === 'DELETE') return { sql: source, values }
  const insert = verb === 'INSERT' && parts[1]?.text.toUpperCase() === 'INTO'
  const table = parts[insert ? 2 : 1]?.text.toLowerCase()
  if ((!insert && verb !== 'UPDATE') || !table || !tables.has(table)) throw new Error('Unsupported audit write')
  validateBindings(parts, values.length)
  const utcClock = (clock: string) => engine === 'postgres' && utcTimestampTables.has(table)
    ? `(${clock} AT TIME ZONE 'UTC')` : clock
  const now = utcClock(engine === 'postgres' ? 'statement_timestamp()' : 'now()')
  const context = { engine, table, actor: `$${values.length + 1}::text`, now }
  const statement = source.slice(parts[0]!.start, tail?.text === ';' ? tail.start : tail?.end)
  const sql = insert ? auditInsert(statement, context) : statement
  const update = !insert || parts.some((t, i) => !t.depth && t.text.toUpperCase() === 'UPDATE'
    && parts[i - 1]?.text.toUpperCase() === 'DO')
  const stamped = update ? auditUpdate(sql, { ...context, now: utcClock('clock_timestamp()') }) : sql
  return compact(stamped, [...values, userId])
}

function audited(tx: Transaction, actor: string): Transaction {
  const engine = tx.engine ?? 'postgres'
  function prepare(source: string, params?: unknown[]) {
    const { sql, values } = prepareAudit(engine, actor, source, params)
    return [sql, values] as const
  }
  return {
    engine,
    async rows<T extends Record<string, unknown>>(sql: string, values?: unknown[]) {
      return tx.rows<T>(...prepare(sql, values))
    },
    async run(sql, values) { return tx.run(...prepare(sql, values)) },
    async exec(sql) { await tx.run(...prepare(sql)) },
  }
}

export function auditDatabase(database: Database): Database {
  return {
    close: () => database.close(),
    transaction(use) {
      // Capture before waiting for a pooled connection or a SQLite write lock.
      const actor = auditUserId() || 'system'
      return database.transaction(tx => use(audited(tx, actor)))
    },
  }
}
