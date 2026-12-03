import { schemaTables } from '../../../schema/index.mjs'
import { auditFields, tokens, type AuditContext, type Token } from './audit-sql.js'

const columns = new Map(schemaTables.flatMap(table =>
  table.columns.map(column => [`${table.name}.${column.name}`, column] as const)))

type Assignment = { sql: string; changed: string }

// Both CASE tests and the assignment must see the same instant. MySQL and
// SQLite already hold the clock stable for a statement. Leave clocks in the
// WHERE clause (notably lease expiration checks) alone.
function stableClock(expression: string): string {
  if (!/\bclock_timestamp\b/i.test(expression)) return expression
  return tokens(expression).reduceRight((sql, token) =>
    token.text.toLowerCase() === 'clock_timestamp'
      ? sql.slice(0, token.start) + 'statement_timestamp' + sql.slice(token.end)
      : sql, expression)
}

function assignment(sql: string, parts: Token[], { table, engine }: AuditContext): Assignment[] {
  const [field, equals, first] = parts
  if (!field || equals?.text !== '=' || !first) throw new Error(`Unsupported SET clause for ${table}`)
  const name = field.text.replace(/^["`]|["`]$/g, '').toLowerCase()
  const column = columns.get(`${table}.${name}`)
  if (!column) throw new Error(`Unknown column in SET clause for ${table}`)
  if (column.identity) throw new Error(`Generated primary key ${table}.${name} is immutable`)
  if (auditFields.includes(name)) return []

  const source = sql.slice(first.start, parts[parts.length - 1]!.end)
  const value = engine === 'postgres' ? stableClock(source) : source
  const original = `${table}.${field.text}`
  let comparison = `(${value})`
  if (engine === 'mysql' && (column.type === 'json' || column.type === 'text-list')) {
    comparison = `CAST(${value} AS JSON)`
  } else if (engine === 'postgres' && column.type === 'instant' && column.precision !== undefined) {
    comparison = `CAST(${value} AS TIMESTAMPTZ(${column.precision}))`
  }
  const changed = engine === 'mysql'
    ? `NOT (${original} <=> ${comparison})`
    : `${original} IS DISTINCT FROM ${comparison}`
  return [{ sql: `${field.text} = ${value}`, changed }]
}

// Supports the repository's single-table UPDATE and ON CONFLICT DO UPDATE.
// MySQL applies assignments left-to-right, so inspect the original row and
// assign both audit fields before any of the business fields.
export function auditUpdate(sql: string, context: AuditContext): string {
  const top = tokens(sql).filter(token => token.depth === 0)
  const set = top.findIndex(token => token.text.toUpperCase() === 'SET')
  if (set < 0 || (top[0]?.text.toUpperCase() === 'UPDATE' && set !== 2)) {
    throw new Error('Expected a single table and SET in audited update')
  }
  const end = top.findIndex((t, i) => i > set && /^(WHERE|RETURNING)$/i.test(t.text))
  const fields = top.slice(set + 1, end < 0 ? undefined : end)
  const separators = [-1, ...fields.flatMap((t, i) => t.text === ',' ? [i] : []), fields.length]
  const writes = separators.slice(1).flatMap((last, i) =>
    assignment(sql, fields.slice(separators[i]! + 1, last), context))

  const changed = writes.map(write => write.changed).join(' OR ')
  const { table, actor, now } = context
  const updates = writes.length === 0 ? [`updated_at = ${table}.updated_at`] : [
    `updated_at = CASE WHEN ${changed} THEN ${now} ELSE ${table}.updated_at END`,
    `updated_by_user_id = CASE WHEN ${changed} THEN ${actor} ELSE ${table}.updated_by_user_id END`,
    ...writes.map(write => write.sql),
  ]
  const suffix = end < 0 ? '' : ' ' + sql.slice(top[end]!.start)
  return sql.slice(0, top[set]!.end) + ' ' + updates.join(', ') + suffix
}
