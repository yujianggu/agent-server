import { businessDashboardIdentitySchemaStatements, schemaTables, schemaTablesV64 } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'

const folders = 'business_dashboard_folders'
const reports = 'business_dashboard_reports'
const pins = 'business_dashboard_pins'
const aliases = 'business_dashboard_legacy_ids'
const originals = [folders, reports, pins]
const names = [...originals, aliases]
const shadow = (name: string) => `v65_next_${name}`
const backup = (name: string) => `v65_data_${name}`
const quote = (name: string) => `"${name}"`
type TableName = (name: string) => string
type Counter = number | string | null

function text(value: string, engine: Engine) {
  return `CAST(${value} AS ${engine === 'mysql' ? 'CHAR' : 'TEXT'})`
}

const references = new Map([
  [reports, { table: folders, key: 'folder_id' }],
  [pins, { table: reports, key: 'report_id' }],
])

async function copyDashboards(tx: Transaction, engine: Engine, source: TableName, destination: TableName) {
  for (const name of originals) {
    const table = schemaTables.find(table => table.name === name)!
    const oldTable = schemaTablesV64.find(table => table.name === name)!
    const ref = references.get(name)
    const parent = ref ? ` JOIN ${quote(source(ref.table))} parent ON (parent.workspace_id, parent.${ref.key})
      = (original.workspace_id, original.${ref.key})` : ''
    const fields = table.columns.map(({ name: column, type }) => {
      if (column === ref?.key) return 'parent.id'
      const value = `original.${quote(column)}`
      if (engine === 'postgres' && type === 'instant' && table.utcTimestamps && !oldTable.utcTimestamps) return `${value} AT TIME ZONE 'UTC'`
      return value
    })
    const [{ count: before } = { count: 0 }] = await tx.rows<{ count: Counter }>(`SELECT COUNT(*) AS count FROM ${quote(source(name))}`)
    await tx.exec(`INSERT INTO ${quote(destination(name))} (${table.columns.map(column => quote(column.name)).join(', ')})
      SELECT ${fields.join(', ')} FROM ${quote(source(name))} original${parent}`)
    const [{ count: after } = { count: 0 }] = await tx.rows<{ count: Counter }>(`SELECT COUNT(*) AS count FROM ${quote(destination(name))}`)
    if (String(before) !== String(after)) throw new Error(`Cannot migrate unresolved business dashboard reference in ${name}`)
  }
  const now = new Date()
  for (const [kind, name, column, links] of [
    ['folder', folders, 'folder_id', 'id, NULL'],
    ['report', reports, 'report_id', 'NULL, id'],
  ] as const) {
    await tx.run(`INSERT INTO ${quote(destination(aliases))} (workspace_id, resource_type, legacy_id, folder_id, report_id,
      created_at, updated_at, created_by_user_id, updated_by_user_id)
      SELECT workspace_id, '${kind}', LOWER(${text(column, engine)}), ${links}, $1, $1, 'system', 'system'
      FROM ${quote(source(name))}`, [now])
  }
}

async function counters(tx: Transaction, engine: Engine) {
  const result = new Map<string, Counter>()
  if (engine === 'mysql') {
    const [settings] = await tx.rows<{ expiry: number | string }>('SELECT @@SESSION.information_schema_stats_expiry AS expiry')
    const expiry = String(settings?.expiry)
    if (!/^\d+$/u.test(expiry)) throw new Error('Could not read MySQL statistics expiry')
    await tx.exec('SET SESSION information_schema_stats_expiry = 0')
    try {
      const rows = await tx.rows<{ table_name: string; value: Counter }>(`SELECT table_name AS table_name, auto_increment AS value
        FROM information_schema.tables WHERE table_schema = DATABASE()`)
      for (const { table_name: name, value } of rows) if (originals.includes(name)) result.set(name, value)
    } finally {
      await tx.exec(`SET SESSION information_schema_stats_expiry = ${expiry}`)
    }
  } else if (engine === 'postgres') {
    for (const name of originals) {
      const [row] = await tx.rows<{ value: Counter }>("SELECT pg_sequence_last_value(pg_get_serial_sequence($1, 'id')::regclass) AS value", [name])
      result.set(name, row?.value ?? null)
    }
  }
  return result
}

async function restoreCounters(tx: Transaction, engine: Engine, destination: TableName, values: Map<string, Counter>) {
  for (const [name, value] of values) {
    const target = destination(name)
    if (engine === 'postgres') {
      await tx.rows(`SELECT setval(pg_get_serial_sequence($1, 'id'), latest) FROM (
        SELECT GREATEST(MAX(id), CAST($2 AS BIGINT)) AS latest FROM ${quote(target)}
      ) previous WHERE latest IS NOT NULL`, [target, value === null ? null : String(value)])
    } else if (engine === 'mysql' && /^[1-9]\d*$/u.test(String(value))) {
      await tx.exec(`ALTER TABLE ${quote(target)} AUTO_INCREMENT = ${value}`)
    }
  }
}

type Receipt = { id: Counter; result: Record<string, unknown>; current_id: Counter; recorded_folder: Counter; current_folder: Counter }

async function rewriteReceipts(tx: Transaction, engine: Engine) {
  const jsonField = (field: string) => engine === 'postgres' ? `q.result ->> '${field}'` : engine === 'sqlite'
    ? `JSON_EXTRACT(q.result, '$.${field}')` : `JSON_UNQUOTE(JSON_EXTRACT(q.result, '$.${field}'))`
  const limit = 200
  let after = '0'
  for (;;) {
    const receipts = await tx.rows<Receipt>(`SELECT q.id, q.result, COALESCE(entity.folder_id, entity.report_id) AS current_id,
        previous_folder.folder_id AS recorded_folder, report.folder_id AS current_folder
      FROM idempotency_requests q JOIN ${aliases} entity ON entity.workspace_id = q.workspace_id
        AND entity.resource_type = CASE q.operation WHEN 'create-folder' THEN 'folder' ELSE 'report' END
        AND entity.legacy_id = LOWER(${jsonField('id')})
      LEFT JOIN ${aliases} previous_folder ON previous_folder.workspace_id = q.workspace_id
        AND previous_folder.resource_type = 'folder' AND previous_folder.legacy_id = LOWER(${jsonField('folderId')})
      LEFT JOIN ${reports} report ON (report.workspace_id, report.id) = (q.workspace_id, entity.report_id)
      WHERE q.id > CAST($1 AS BIGINT) AND q.scope_id = 'business-dashboards' AND q.operation IN ('create-folder', 'create-report')
      ORDER BY q.id LIMIT ${limit}`, [after])
    for (const receipt of receipts) {
      const folderId = receipt.recorded_folder ?? receipt.current_folder
      const result = { ...receipt.result, id: String(receipt.current_id), ...(folderId === null ? {} : { folderId: String(folderId) }) }
      await tx.run('UPDATE idempotency_requests SET result = $2 WHERE id = CAST($1 AS BIGINT)',
        [String(receipt.id), JSON.stringify(result)])
    }
    if (receipts.length < limit) return
    after = String(receipts.at(-1)!.id)
  }
}

async function discardMysqlTables(tx: Transaction, tables: string[]) {
  await tx.exec('SET SESSION foreign_key_checks = 0')
  try {
    await tx.exec(`DROP TABLE IF EXISTS ${tables.map(quote).join(', ')}`)
  } finally {
    await tx.exec('SET SESSION foreign_key_checks = 1')
  }
}

function mysqlDefinitions() {
  return businessDashboardIdentitySchemaStatements('mysql', schemaTables.filter(table => names.includes(table.name)).map((table, i) => ({
    ...table, name: shadow(table.name), constraints: table.constraints.map((key, j) => {
      if (key.references) return { ...key, name: `v65_fk_${i}_${j}`, references: {
        ...key.references, table: names.includes(key.references.table) ? shadow(key.references.table) : key.references.table,
      } }
      return key.kind === 'check' ? { ...key, name: `v65_ck_${i}_${j}` } : key
    }),
  })))
}

async function installTables(tx: Transaction, engine: Engine, source: TableName, destination: TableName, statements: string[], values: Map<string, Counter>) {
  const isCreate = (sql: string) => sql.startsWith('CREATE TABLE')
  for (const sql of statements.filter(isCreate)) await tx.exec(sql)
  await copyDashboards(tx, engine, source, destination)
  await restoreCounters(tx, engine, destination, values)
  for (const sql of statements.filter(sql => !isCreate(sql))) await tx.exec(sql)
}

export async function migrateDashboardIds(tx: Transaction, engine: Engine, legacySchema: boolean) {
  if (legacySchema) {
    if (engine === 'postgres') await tx.exec(`LOCK TABLE ${originals.map(quote).join(', ')} IN ACCESS EXCLUSIVE MODE`)
    const values = await counters(tx, engine)
    if (engine === 'mysql') {
      await discardMysqlTables(tx, names.map(shadow))
      await installTables(tx, engine, name => name, shadow, mysqlDefinitions(), values)
      const retiring = originals.map(name => `${quote(name)} TO ${quote(backup(name))}`)
      const installing = names.map(name => `${quote(shadow(name))} TO ${quote(name)}`)
      await tx.exec(`RENAME TABLE ${[...retiring, ...installing].join(', ')}`)
    } else {
      const lifetime = engine === 'postgres' ? ' ON COMMIT DROP' : ''
      for (const name of originals) await tx.exec(`CREATE TEMPORARY TABLE ${quote(backup(name))}${lifetime} AS SELECT * FROM ${quote(name)}`)
      if (engine === 'postgres') await tx.exec(`DROP TABLE ${originals.map(quote).join(', ')}`)
      else for (const name of [...originals].reverse()) await tx.exec(`DROP TABLE ${quote(name)}`)
      await installTables(tx, engine, backup, name => name, businessDashboardIdentitySchemaStatements(engine), values)
      if (engine === 'sqlite') for (const name of originals) await tx.exec(`DROP TABLE temp.${quote(backup(name))}`)
    }
  }
  if (engine === 'mysql') {
    // The marker and receipt updates may still be pending after the atomic swap.
    await discardMysqlTables(tx, originals.map(backup))
    await tx.exec('START TRANSACTION')
  }
  await rewriteReceipts(tx, engine)
}
