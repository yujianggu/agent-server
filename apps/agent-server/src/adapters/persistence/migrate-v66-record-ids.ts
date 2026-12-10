import { schemaTables, schemaTablesV65, workspaceRecordIdentitySchemaStatements } from '../../../schema/index.mjs'
import type { Transaction } from './database.js'

const identities = [
  { table: 'home_work_items', column: 'work_item_id', alias: 'home_work_item_legacy_ids', reference: 'work_item_id', owner: true },
  { table: 'expert_folders', column: 'folder_id', alias: 'expert_folder_legacy_ids', reference: 'folder_id', owner: false },
  { table: 'market_items', column: 'item_id', alias: 'market_item_legacy_ids', reference: 'item_id', owner: false },
] as const
const references = new Map([
  ['experts', { column: 'folder_id', parent: identities[1] }],
  ['repository_skill_snapshots', { column: 'item_id', parent: identities[2] }],
  ['managed_skill_installations', { column: 'repository_item_id', parent: identities[2] }],
])
const rebuilt = new Set([...identities.map(identity => identity.table), ...references.keys()])
// Replacing a table also replaces the physical targets of its inbound foreign keys.
for (let size = 0; size !== rebuilt.size;) {
  size = rebuilt.size
  for (const table of schemaTablesV65) {
    if (table.constraints.some(key => key.references && rebuilt.has(key.references.table))) rebuilt.add(table.name)
  }
}
const originalTables = schemaTablesV65.filter(table => rebuilt.has(table.name))
const previous = new Map(originalTables.map(table => [table.name, table]))
const originals = originalTables.map(table => table.name)
const aliasNames = new Set<string>(identities.map(identity => identity.alias))
const currentTables = schemaTables.filter(table => rebuilt.has(table.name) || aliasNames.has(table.name))
const quote = (name: string) => `"${name}"`
const shadow = (name: string) => `v66_next_${name}`
const backup = (name: string) => `v66_data_${name}`
type Table = (typeof schemaTables)[number]
type TableName = (name: string) => string

async function readCounters(tx: Transaction): Promise<Map<string, string | null>> {
  if (tx.engine === 'mysql') {
    const [setting] = await tx.rows<{ expiry: number | string }>('SELECT @@SESSION.information_schema_stats_expiry AS expiry')
    const expiry = String(setting?.expiry)
    if (!/^\d+$/u.test(expiry)) throw new Error('Could not read MySQL statistics expiry')
    await tx.exec('SET SESSION information_schema_stats_expiry = 0')
    try {
      const rows = await tx.rows<{ table_name: string; value: number | string | null }>(`SELECT table_name AS table_name,
        auto_increment AS value FROM information_schema.tables WHERE table_schema = DATABASE()`)
      return new Map(rows.filter(row => rebuilt.has(row.table_name))
        .map(row => [row.table_name, row.value === null ? null : String(row.value)]))
    } finally {
      await tx.exec(`SET SESSION information_schema_stats_expiry = ${expiry}`)
    }
  }
  const counters = new Map<string, string | null>()
  for (const table of originalTables) {
    if (tx.engine === 'sqlite' && !table.sqliteAutoincrement) continue
    const query = tx.engine === 'sqlite' ? 'SELECT seq AS value FROM sqlite_sequence WHERE name = $1'
      : "SELECT pg_sequence_last_value(pg_get_serial_sequence($1, 'id')::regclass) AS value"
    const [row] = await tx.rows<{ value: number | string | null }>(query, [table.name])
    counters.set(table.name, row?.value == null ? null : String(row.value))
  }
  return counters
}

async function restoreCounter(tx: Transaction, table: string, value: string | null) {
  if (tx.engine === 'postgres') {
    await tx.rows(`SELECT setval(pg_get_serial_sequence($1, 'id'), latest) FROM (
      SELECT GREATEST(MAX(id), CAST($2 AS BIGINT)) AS latest FROM ${quote(table)}
    ) previous WHERE latest IS NOT NULL`, [table, value])
  } else if (tx.engine === 'sqlite' && value !== null) {
    await tx.run('INSERT INTO sqlite_sequence (name, seq) SELECT $1, 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = $1)', [table])
    await tx.run('UPDATE sqlite_sequence SET seq = MAX(seq, CAST($2 AS INTEGER)) WHERE name = $1', [table, value])
  } else if (tx.engine === 'mysql' && value !== null && /^[1-9][0-9]*$/u.test(value)) {
    await tx.exec(`ALTER TABLE ${quote(table)} AUTO_INCREMENT = ${value}`)
  }
}

async function copyTable(tx: Transaction, table: Table, source: TableName, target: TableName) {
  const identity = references.get(table.name)
  const from = `FROM ${quote(source(table.name))} original` + (identity
    ? ` LEFT JOIN ${quote(source(identity.parent.table))} mapped
      ON mapped.workspace_id = original.workspace_id AND mapped.${quote(identity.parent.column)} = original.${quote(identity.column)}` : '')
  if (identity && (await tx.rows(`SELECT original.id ${from} WHERE original.${quote(identity.column)} IS NOT NULL
    AND mapped.id IS NULL LIMIT 1`)).length) throw new Error(`Cannot migrate unresolved reference in ${table.name}.${identity.column}`)
  const columns = table.columns.filter(column => column.generatedValue === undefined)
  const select = columns.map(column => {
    if (column.name === identity?.column) return 'mapped.id'
    if (table.name === 'market_items' && column.name === 'openai_seed_path') return 'NULL'
    const value = `original.${quote(column.name)}`
    const old = previous.get(table.name)!
    const wasUtc = old.utcTimestamps || old.columns.find(field => field.name === column.name)?.utcTimestamp
    if (tx.engine === 'postgres' && column.type === 'instant' && (table.utcTimestamps || column.utcTimestamp) && !wasUtc) {
      return `${value} AT TIME ZONE 'UTC'`
    }
    return value
  })
  await tx.exec(`INSERT INTO ${quote(target(table.name))} (${columns.map(column => quote(column.name)).join(', ')})
    SELECT ${select.join(', ')} ${from}`)
}

async function copyAliases(tx: Transaction, source: TableName, target: TableName) {
  const now = new Date()
  const text = tx.engine === 'mysql' ? 'CHAR' : 'TEXT'
  for (const identity of identities) {
    const scope = identity.owner ? 'workspace_id, user_id' : 'workspace_id'
    await tx.run(`INSERT INTO ${quote(target(identity.alias))} (${scope}, legacy_id, ${quote(identity.reference)},
      created_at, updated_at, created_by_user_id, updated_by_user_id)
      SELECT ${scope}, LOWER(CAST(${quote(identity.column)} AS ${text})), id, $1, $1, 'system', 'system'
      FROM ${quote(source(identity.table))}`, [now])
  }
}

async function rewriteHomeReceipts(tx: Transaction) {
  const resultId = tx.engine === 'postgres' ? "q.result ->> 'id'" : tx.engine === 'sqlite'
    ? "JSON_EXTRACT(q.result, '$.id')" : "JSON_UNQUOTE(JSON_EXTRACT(q.result, '$.id'))"
  type Receipt = { id: string | number; result: Record<string, unknown>; work_item_id: string | number }
  const limit = 200
  let after = '0'
  for (;;) {
    const rows = await tx.rows<Receipt>(`SELECT q.id, q.result, old.work_item_id FROM idempotency_requests q
      JOIN home_work_item_legacy_ids old ON old.workspace_id = q.workspace_id AND old.user_id = q.user_id
        AND old.legacy_id = LOWER(${resultId})
      WHERE q.id > CAST($1 AS BIGINT) AND q.scope_id = 'home' AND q.operation = 'create-work-item'
      ORDER BY q.id LIMIT ${limit}`, [after])
    for (const row of rows) {
      await tx.run('UPDATE idempotency_requests SET result = $2 WHERE id = CAST($1 AS BIGINT)',
        [String(row.id), JSON.stringify({ ...row.result, id: String(row.work_item_id) })])
    }
    if (rows.length < limit) return
    after = String(rows.at(-1)!.id)
  }
}

function definitions(tx: Transaction) {
  const tables = tx.engine !== 'mysql' ? currentTables : currentTables.map((table, i) => ({
    ...table,
    name: shadow(table.name),
    constraints: table.constraints.map((key, j) => {
      if (key.references) return { ...key, name: `v66_fk_${i}_${j}`, references: {
        ...key.references, table: rebuilt.has(key.references.table) ? shadow(key.references.table) : key.references.table,
      } }
      return key.kind === 'check' ? { ...key, name: `v66_ck_${i}_${j}` } : key
    }),
  }))
  return workspaceRecordIdentitySchemaStatements(tx.engine ?? 'postgres', tables)
}

async function install(tx: Transaction, source: TableName, target: TableName, counters: Map<string, string | null>) {
  const statements = definitions(tx)
  const isTable = (sql: string) => sql.startsWith('CREATE TABLE') || sql.startsWith('-- Set the staged')
  for (const sql of statements.filter(isTable)) await tx.exec(sql)
  for (const table of currentTables.filter(table => previous.has(table.name))) {
    await copyTable(tx, table, source, target)
    await restoreCounter(tx, target(table.name), counters.get(table.name) ?? null)
  }
  await copyAliases(tx, source, target)
  for (const sql of statements.filter(sql => !isTable(sql))) await tx.exec(sql)
}

async function dropMysqlCopies(tx: Transaction, copies: string[]) {
  await tx.exec('SET SESSION foreign_key_checks = 0')
  try { await tx.exec(`DROP TABLE IF EXISTS ${copies.map(quote).join(', ')}`) }
  finally { await tx.exec('SET SESSION foreign_key_checks = 1') }
}

export async function migrateV66RecordIds(tx: Transaction, legacySchema: boolean) {
  const engine = tx.engine
  if (legacySchema) {
    if (engine === 'postgres') await tx.exec(`LOCK TABLE ${originals.map(quote).join(', ')} IN ACCESS EXCLUSIVE MODE`)
    const counters = await readCounters(tx)
    if (engine === 'mysql') {
      await dropMysqlCopies(tx, currentTables.map(table => shadow(table.name)))
      await install(tx, name => name, shadow, counters)
      const moves = [...originals.map(name => [name, backup(name)]), ...currentTables.map(({ name }) => [shadow(name), name])]
      await tx.exec(`RENAME TABLE ${moves.map(pair => pair.map(quote).join(' TO ')).join(', ')}`)
    } else {
      const lifetime = engine === 'postgres' ? ' ON COMMIT DROP' : ''
      for (const name of originals) await tx.exec(`CREATE TEMPORARY TABLE ${quote(backup(name))}${lifetime} AS SELECT * FROM ${quote(name)}`)
      if (engine === 'postgres') await tx.exec(`DROP TABLE ${originals.map(quote).join(', ')}`)
      else for (const name of [...originals].reverse()) await tx.exec(`DROP TABLE ${quote(name)}`)
      await install(tx, backup, name => name, counters)
      if (engine === 'sqlite') for (const name of originals) await tx.exec(`DROP TABLE temp.${quote(backup(name))}`)
    }
  }
  if (engine === 'mysql') {
    // A committed swap can outlive the connection that was publishing the v66 marker.
    await dropMysqlCopies(tx, originals.map(backup))
    await tx.exec('START TRANSACTION')
  }
  await rewriteHomeReceipts(tx)
}
