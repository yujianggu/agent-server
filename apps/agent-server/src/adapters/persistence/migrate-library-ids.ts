import { libraryIdentitySchemaStatements, schemaTablesV63, schemaTablesV64 } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'
import { rewriteLibraryIdentityHistory, type LibraryIdentityKind } from './migrate-library-history.js'

const aliasTable = 'library_legacy_ids'
const identities = {
  library_sources: { kind: 'source', column: 'source_id' },
  library_spaces: { kind: 'space', column: 'space_id' },
  library_items: { kind: 'item', column: 'item_id' },
  library_item_versions: { kind: 'version', column: 'version_id' },
} as const satisfies Record<string, { kind: LibraryIdentityKind; column: string }>

type EntityTable = keyof typeof identities
type Table = (typeof schemaTablesV64)[number]
type Reference = { column: string; entity: EntityTable }
type TableName = (name: string) => string
const previous = new Map(schemaTablesV63.map(table => [table.name, table]))
const rebuilt = new Set([...Object.keys(identities), aliasTable, 'idempotency_requests'])
// Include every inbound FK so PostgreSQL can drop the old tables together and
// MySQL's atomic rename keeps all references attached to the new tables.
for (let size = 0; size !== rebuilt.size;) {
  size = rebuilt.size
  for (const table of schemaTablesV64) {
    if (table.constraints.some(constraint => constraint.references && rebuilt.has(constraint.references.table))) {
      rebuilt.add(table.name)
    }
  }
}
const tables = schemaTablesV64.filter(table => rebuilt.has(table.name))
const originals = tables.filter(table => table.name !== aliasTable)
const backup = (name: string) => `v64_data_${name}`
const shadow = (name: string) => `v64_next_${name}`
const quote = (name: string) => `"${name}"`

function referenceColumns(table: Table): Reference[] {
  const columns = new Map<string, EntityTable>()
  for (const { references, columns: local } of previous.get(table.name)!.constraints) {
    if (!references || !Object.hasOwn(identities, references.table)) continue
    const entity = references.table as EntityTable
    const index = references.columns.indexOf(identities[entity].column)
    if (index >= 0 && local?.[index]) columns.set(local[index], entity)
  }
  // A placement carries its source through the composite item and space FKs.
  if (table.name === 'library_space_items') columns.set('source_id', 'library_sources')
  return [...columns].map(([column, entity]) => ({ column, entity }))
}

function text(value: string, engine: Engine) {
  return `CAST(${value} AS ${engine === 'mysql' ? 'CHAR' : 'TEXT'})`
}

async function copyTable(tx: Transaction, engine: Engine, table: Table, source: TableName, destination: string) {
  const refs = referenceColumns(table)
  const from = `FROM ${quote(source(table.name))} original ${refs.map(({ column, entity }, i) =>
    `LEFT JOIN ${quote(source(entity))} mapped${i} ON mapped${i}.workspace_id = original.workspace_id
      AND mapped${i}.${quote(identities[entity].column)} = original.${quote(column)}`).join('\n')}`
  const missing = refs.map(({ column }, i) => `(original.${quote(column)} IS NOT NULL AND mapped${i}.id IS NULL)`)
  if (missing.length && (await tx.rows(`SELECT original.id ${from} WHERE ${missing.join(' OR ')} LIMIT 1`)).length) {
    throw new Error(`Cannot migrate unresolved library reference in ${table.name}`)
  }

  const columns = table.columns.filter(column => column.generatedValue === undefined)
  const select = columns.map(({ name, type }) => {
    const i = refs.findIndex(ref => ref.column === name)
    if (i >= 0) return `mapped${i}.id`
    const value = `original.${quote(name)}`
    if (table.name === 'message_files' && name === 'file_id') {
      return `CASE WHEN original.kind <> 'library-version' THEN ${text('original.file_id', engine)} END`
    }
    if (table.name === 'library_item_versions' && name === 'blob_key') {
      const item = refs.findIndex(ref => ref.column === 'item_id')
      return `CASE WHEN mapped${item}.remote_key IS NULL THEN ${text('original.version_id', engine)} END`
    }
    if (engine === 'postgres' && type === 'instant' && table.utcTimestamps && !previous.get(table.name)?.utcTimestamps) {
      return `${value} AT TIME ZONE 'UTC'`
    }
    return value
  })
  await tx.exec(`INSERT INTO ${quote(destination)} (${columns.map(({ name }) => quote(name)).join(', ')}) SELECT ${select.join(', ')} ${from}`)
}

async function copyAliases(tx: Transaction, engine: Engine, source: TableName, destination: string) {
  const now = new Date()
  for (const [name, { kind, column }] of Object.entries(identities)) {
    await tx.run(`INSERT INTO ${quote(destination)} (workspace_id, resource_type, legacy_id, resource_id,
      created_at, updated_at, created_by_user_id, updated_by_user_id)
      SELECT workspace_id, '${kind}', LOWER(${text(quote(column), engine)}), id, $1, $1, 'system', 'system'
      FROM ${quote(source(name))}`, [now])
  }
}

async function readCounters(tx: Transaction, engine: Engine) {
  const counters = new Map<string, string | null>()
  if (engine === 'mysql') {
    const [settings] = await tx.rows<{ expiry: number | string }>('SELECT @@SESSION.information_schema_stats_expiry AS expiry')
    const expiry = String(settings?.expiry)
    if (!/^\d+$/u.test(expiry)) throw new Error('Could not read MySQL statistics expiry')
    await tx.exec('SET SESSION information_schema_stats_expiry = 0')
    try {
      const rows = await tx.rows<{ table_name: string; value: string | number | null }>(`SELECT table_name AS table_name,
        auto_increment AS value FROM information_schema.tables WHERE table_schema = DATABASE()`)
      for (const { table_name: name, value } of rows) if (rebuilt.has(name)) counters.set(name, value === null ? null : String(value))
    } finally {
      await tx.exec(`SET SESSION information_schema_stats_expiry = ${expiry}`)
    }
    return counters
  }
  for (const table of originals) {
    if (engine === 'sqlite' && !previous.get(table.name)?.sqliteAutoincrement) continue
    const sql = engine === 'sqlite' ? 'SELECT seq AS value FROM sqlite_sequence WHERE name = $1'
      : "SELECT pg_sequence_last_value(pg_get_serial_sequence($1, 'id')::regclass) AS value"
    const [row] = await tx.rows<{ value: string | number | null }>(sql, [table.name])
    counters.set(table.name, row?.value == null ? null : String(row.value))
  }
  return counters
}

async function restoreCounter(tx: Transaction, engine: Engine, name: string, value: string | null) {
  if (engine === 'postgres') {
    await tx.rows(`SELECT setval(pg_get_serial_sequence($1, 'id'), last_id) FROM (
      SELECT GREATEST(MAX(id), CAST($2 AS BIGINT)) AS last_id FROM ${quote(name)}
    ) previous WHERE last_id IS NOT NULL`, [name, value])
  } else if (engine === 'sqlite' && value !== null) {
    await tx.run('INSERT INTO sqlite_sequence (name, seq) SELECT $1, 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = $1)', [name])
    await tx.run('UPDATE sqlite_sequence SET seq = MAX(seq, CAST($2 AS INTEGER)) WHERE name = $1', [name, value])
  } else if (engine === 'mysql' && value !== null && /^[1-9][0-9]*$/u.test(value)) {
    await tx.exec(`ALTER TABLE ${quote(name)} AUTO_INCREMENT = ${value}`)
  }
}

async function installTables(tx: Transaction, engine: Engine, counters: Map<string, string | null>,
  source: TableName, target: TableName, definitions: string[]) {
  const create = definitions.filter(sql => engine === 'mysql' ? !/^(ALTER TABLE|CREATE TRIGGER)/u.test(sql) : sql.startsWith('CREATE TABLE'))
  for (const sql of create) await tx.exec(sql)
  for (const table of originals) {
    await copyTable(tx, engine, table, source, target(table.name))
    await restoreCounter(tx, engine, target(table.name), counters.get(table.name) ?? null)
  }
  await copyAliases(tx, engine, source, target(aliasTable))
  await rewriteLibraryIdentityHistory(tx, target)
  for (const statement of definitions.filter(sql => !create.includes(sql))) await tx.exec(statement)
}

async function discardMysqlTables(tx: Transaction, names: string[]) {
  await tx.exec('SET SESSION foreign_key_checks = 0')
  try {
    await tx.exec(`DROP TABLE IF EXISTS ${names.map(quote).join(', ')}`)
  } finally {
    await tx.exec('SET SESSION foreign_key_checks = 1')
  }
}

function mysqlDefinitions() {
  return libraryIdentitySchemaStatements('mysql', tables.map((table, i) => ({
    ...table,
    name: shadow(table.name),
    constraints: table.constraints.map((key, j) => {
      if (key.references) return { ...key, name: `v64_fk_${i}_${j}`, references: {
        ...key.references,
        table: rebuilt.has(key.references.table) ? shadow(key.references.table) : key.references.table,
      } }
      return key.kind === 'check' ? { ...key, name: `v64_ck_${i}_${j}` } : key
    }),
  })))
}

export async function migrateLibraryIds(tx: Transaction, engine: Engine, legacySchema: boolean) {
  const names = originals.map(table => table.name)
  if (legacySchema) {
    if (engine === 'postgres') await tx.exec(`LOCK TABLE ${names.map(quote).join(', ')} IN ACCESS EXCLUSIVE MODE`)
    const counters = await readCounters(tx, engine)
    if (engine === 'mysql') {
      await discardMysqlTables(tx, tables.map(table => shadow(table.name)))
      await installTables(tx, engine, counters, name => name, shadow, mysqlDefinitions())
      const retired = names.map(name => `${quote(name)} TO ${quote(backup(name))}`)
      const installed = tables.map(({ name }) => `${quote(shadow(name))} TO ${quote(name)}`)
      await tx.exec(`RENAME TABLE ${[...retired, ...installed].join(', ')}`)
    } else {
      const lifetime = engine === 'postgres' ? ' ON COMMIT DROP' : ''
      for (const name of names) await tx.exec(`CREATE TEMPORARY TABLE ${quote(backup(name))}${lifetime} AS SELECT * FROM ${quote(name)}`)
      if (engine === 'postgres') await tx.exec(`DROP TABLE ${names.map(quote).join(', ')}`)
      else for (const name of names) await tx.exec(`DROP TABLE ${quote(name)}`)
      await installTables(tx, engine, counters, backup, name => name, libraryIdentitySchemaStatements(engine, tables))
      if (engine === 'sqlite') for (const name of names) await tx.exec(`DROP TABLE temp.${quote(backup(name))}`)
    }
  }
  if (engine === 'mysql') {
    // The atomic rename can succeed before the version marker commits.
    await discardMysqlTables(tx, names.map(backup))
    await tx.exec('START TRANSACTION')
  }
}
