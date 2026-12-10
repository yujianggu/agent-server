import { conversationIdentitySchemaStatements, schemaTablesV62 } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'

const aliasTable = 'conversation_legacy_ids'
const tables = schemaTablesV62.filter(table => table.name === 'conversations'
  || table.columns.some(column => column.name === 'conversation_id'))
const legacyTables = tables.filter(table => table.name !== aliasTable).map(table => table.name)
const backup = (name: string) => `v62_data_${name}`
const replacement = (name: string) => `v62_next_${name}`
const quote = (name: string) => `"${name}"`

function copyPlan(table: (typeof tables)[number], engine: Engine) {
  if (table.name === aliasTable) return {
    columns: ['workspace_id', 'legacy_conversation_id', 'conversation_id'],
    source: `SELECT workspace_id, LOWER(conversation_id${engine === 'postgres' ? '::text' : ''}) AS legacy_conversation_id,
      id AS conversation_id FROM conversations`,
  }
  const columns = table.columns.filter(column => column.generatedValue === undefined).map(column => column.name)
  const selected = columns.map(column => column === 'conversation_id' ? 'chat.id AS conversation_id' : `original.${quote(column)}`)
  const parent = table.name === 'conversations' ? '' : ` LEFT JOIN conversations chat
    ON (chat.workspace_id, chat.conversation_id) = (original.workspace_id, original.conversation_id)`
  return { columns, source: `SELECT ${selected.join(', ')} FROM ${quote(table.name)} original${parent}` }
}

async function copyRows(tx: Transaction, destination: string, columns: string[], select: string, now: Date) {
  if (columns.includes('legacy_conversation_id')) {
    await tx.run(`INSERT INTO ${quote(destination)} (${columns.map(quote).join(', ')},
      created_at, updated_at, created_by_user_id, updated_by_user_id)
      SELECT mapped.*, $1, $1, 'system', 'system' FROM (${select}) mapped`, [now])
  } else {
    await tx.exec(`INSERT INTO ${quote(destination)} (${columns.map(quote).join(', ')}) ${select}`)
  }
}

async function rebuildTransactional(tx: Transaction, engine: 'postgres' | 'sqlite', now: Date) {
  const sequenceValues = new Map<string, string | number | null>()
  if (engine === 'postgres') {
    await tx.exec(`LOCK TABLE ${legacyTables.map(quote).join(', ')}, idempotency_requests IN ACCESS EXCLUSIVE MODE`)
    for (const name of legacyTables) {
      const [row] = await tx.rows<{ value: string | number | null }>(
        "SELECT pg_sequence_last_value(pg_get_serial_sequence($1, 'id')::regclass) AS value", [name])
      sequenceValues.set(name, row?.value ?? null)
    }
  } else {
    const [setting] = await tx.rows<{ foreign_keys: number }>('PRAGMA foreign_keys')
    if (Number(setting?.foreign_keys) !== 0) throw new Error('Conversation migration requires a SQLite schema transaction')
  }

  for (const table of tables) {
    const { source } = copyPlan(table, engine)
    const lifetime = engine === 'postgres' ? ' ON COMMIT DROP' : ''
    await tx.exec(`CREATE TEMPORARY TABLE ${quote(backup(table.name))}${lifetime} AS ${source}`)
  }
  if (engine === 'postgres') await tx.exec(`DROP TABLE ${legacyTables.map(quote).join(', ')}`)
  else for (const name of legacyTables) await tx.exec(`DROP TABLE ${quote(name)}`)

  const definitions = conversationIdentitySchemaStatements(engine)
  for (const statement of definitions.filter(sql => sql.startsWith('CREATE TABLE'))) await tx.exec(statement)
  for (const table of tables) {
    const { columns } = copyPlan(table, engine)
    await copyRows(tx, table.name, columns, `SELECT * FROM ${quote(backup(table.name))}`, now)
  }
  for (const statement of definitions.filter(sql => !sql.startsWith('CREATE TABLE'))) await tx.exec(statement)

  for (const [name, value] of sequenceValues) {
    await tx.rows(`SELECT setval(pg_get_serial_sequence($1, 'id'), last_id) FROM (
      SELECT GREATEST(MAX(id), CAST($2 AS BIGINT)) AS last_id FROM ${quote(name)}
    ) previous WHERE last_id IS NOT NULL`, [name, value === null ? null : String(value)])
  }
  if (engine === 'sqlite') {
    for (const table of tables) await tx.exec(`DROP TABLE temp.${quote(backup(table.name))}`)
  }
}

async function dropMysqlCopies(tx: Transaction, names: string[]) {
  // The discarded copies contain cyclic references to each other only.
  await tx.exec('SET SESSION foreign_key_checks = 0')
  try {
    await tx.exec(`DROP TABLE IF EXISTS ${names.map(quote).join(', ')}`)
  } finally {
    await tx.exec('SET SESSION foreign_key_checks = 1')
  }
}

async function rebuildMysql(tx: Transaction, legacyParent: boolean, now: Date) {
  if (legacyParent) {
    await dropMysqlCopies(tx, tables.map(table => replacement(table.name)))
    const shadows = new Map(tables.map(table => [table.name, replacement(table.name)]))
    const definitions = conversationIdentitySchemaStatements('mysql', tables.map((table, tableIndex) => ({
      ...table,
      name: replacement(table.name),
      constraints: table.constraints.map((key, keyIndex) => {
        if (key.references) return { ...key, name: `v62_fk_${tableIndex}_${keyIndex}`, references: {
          ...key.references, table: shadows.get(key.references.table) ?? key.references.table,
        } }
        return key.kind === 'check' ? { ...key, name: `v62_ck_${tableIndex}_${keyIndex}` } : key
      }),
    })))
    for (const statement of definitions.filter(sql => !sql.startsWith('ALTER TABLE'))) await tx.exec(statement)
    for (const table of tables) {
      const { columns, source } = copyPlan(table, 'mysql')
      await copyRows(tx, replacement(table.name), columns, source, now)
    }
    // Validate all new references before publishing any of the replacement tables.
    for (const statement of definitions.filter(sql => sql.startsWith('ALTER TABLE'))) await tx.exec(statement)
    const retired = legacyTables.map(name => `${quote(name)} TO ${quote(backup(name))}`)
    const installed = tables.map(({ name }) => `${quote(replacement(name))} TO ${quote(name)}`)
    await tx.exec(`RENAME TABLE ${[...retired, ...installed].join(', ')}`)
  }
  // RENAME TABLE is atomic, but MySQL may restart after swapping and before advancing the marker.
  await dropMysqlCopies(tx, legacyTables.map(backup))
  await tx.exec('START TRANSACTION')
}

type Replay = {
  id: string | number
  scope_id: string
  operation: string
  conversation_id: string | number | null
  result: { conversationId?: string } | null
}

async function rewriteReplays(tx: Transaction, engine: Engine) {
  const jsonId = { postgres: "q.result ->> 'conversationId'", sqlite: "json_extract(q.result, '$.conversationId')",
    mysql: "JSON_UNQUOTE(JSON_EXTRACT(q.result, '$.conversationId'))" }[engine]
  let after = '0'
  for (;;) {
    const batch = await tx.rows<Replay>(`SELECT q.id, q.operation, q.scope_id, q.result, old.conversation_id
      FROM idempotency_requests q LEFT JOIN conversation_legacy_ids old ON old.workspace_id = q.workspace_id
        AND old.legacy_conversation_id = LOWER(CASE WHEN q.operation IN ('continue', 'retry') THEN q.scope_id ELSE ${jsonId} END)
      WHERE q.id > CAST($1 AS BIGINT) AND q.operation IN ('create', 'continue', 'retry', 'create-task')
      ORDER BY q.id LIMIT 500`, [after])
    for (const replay of batch) {
      if (replay.conversation_id === null) continue
      const id = String(replay.conversation_id)
      const scoped = replay.operation === 'continue' || replay.operation === 'retry'
      const result = replay.result?.conversationId && (!scoped || replay.result.conversationId.toLowerCase() === replay.scope_id.toLowerCase())
        ? { ...replay.result, conversationId: id } : replay.result
      await tx.run('UPDATE idempotency_requests SET scope_id = $2, result = $3 WHERE id = CAST($1 AS BIGINT)',
        [String(replay.id), scoped ? id : replay.scope_id, result === null ? null : JSON.stringify(result)])
    }
    if (batch.length < 500) return
    after = String(batch.at(-1)!.id)
  }
}

export async function migrateConversationIds(tx: Transaction, engine: Engine, legacyParent: boolean) {
  const now = new Date()
  if (engine === 'mysql') await rebuildMysql(tx, legacyParent, now)
  else await rebuildTransactional(tx, engine, now)
  await rewriteReplays(tx, engine)
}
