import { schemaTables, schemaTablesV64, workspaceRecordIdentitySchemaStatements } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'

const table = 'skill_install_git_operations'
const quote = (name: string) => `"${name}"`
const shadow = 'v65_next_skill_install_git_operations'
const backup = 'v65_data_skill_install_git_operations'

async function counters(tx: Transaction) {
  if (tx.engine === 'postgres') {
    const [row] = await tx.rows<{ value: string | number | null }>("SELECT pg_sequence_last_value(pg_get_serial_sequence($1, 'id')::regclass) AS value", [table])
    return row?.value == null ? null : String(row.value)
  }
  if (tx.engine === 'sqlite') return null
  const [row] = await tx.rows<{ value: string | number | null }>(`SELECT auto_increment AS value FROM information_schema.tables
    WHERE table_schema = DATABASE() AND table_name = $1`, [table])
  return row?.value == null ? null : String(row.value)
}

async function restoreCounter(tx: Transaction, value: string | null, name: string) {
  if (tx.engine === 'postgres') {
    await tx.rows(`SELECT setval(pg_get_serial_sequence($1, 'id'), latest) FROM (
      SELECT GREATEST(MAX(id), CAST($2 AS BIGINT)) AS latest FROM ${quote(name)}
    ) previous WHERE latest IS NOT NULL`, [name, value])
  } else if (value !== null && /^[1-9]\d*$/u.test(value)) await tx.exec(`ALTER TABLE ${quote(name)} AUTO_INCREMENT = ${value}`)
}

function definitions(engine: Engine) {
  const current = schemaTables.find(candidate => candidate.name === table)!
  return workspaceRecordIdentitySchemaStatements(engine, [{
    ...current, name: engine === 'mysql' ? shadow : table, constraints: current.constraints.map((key, i) => key.kind === 'check' ? { ...key, name: `v65_git_ck_${i}` } : key),
  }])
}

async function dropMysql(tx: Transaction, names: string[]) {
  await tx.exec('SET SESSION foreign_key_checks = 0')
  try { await tx.exec(`DROP TABLE IF EXISTS ${names.map(quote).join(', ')}`) }
  finally { await tx.exec('SET SESSION foreign_key_checks = 1') }
}

export async function migrateSkillInstallGitOperationIds(tx: Transaction, engine: Engine, legacySchema: boolean) {
  if (!legacySchema) {
    if (engine === 'mysql') { await dropMysql(tx, [backup]); await tx.exec('START TRANSACTION') }
    return
  }
  if (engine === 'postgres') await tx.exec(`LOCK TABLE ${quote(table)} IN ACCESS EXCLUSIVE MODE`)
  const value = await counters(tx)
  const defs = definitions(engine)
  const columns = schemaTables.find(candidate => candidate.name === table)!.columns.map(column => quote(column.name)).join(', ')
  const oldColumns = schemaTablesV64.find(candidate => candidate.name === table)!.columns
  const select = oldColumns.filter(column => column.name !== 'operation_id').map(({ name, type }) => {
    const column = `original.${quote(name)}`
    return engine === 'postgres' && type === 'instant' ? `${column} AT TIME ZONE 'UTC'` : column
  }).join(', ')
  if (engine === 'mysql') {
    await dropMysql(tx, [shadow])
    for (const sql of defs.filter(statement => statement.startsWith('CREATE TABLE'))) await tx.exec(sql)
    await tx.exec(`INSERT INTO ${quote(shadow)} (${columns}) SELECT ${select} FROM ${quote(table)} original`)
    await restoreCounter(tx, value, shadow)
    for (const sql of defs.filter(statement => !statement.startsWith('CREATE TABLE'))) await tx.exec(sql)
    await tx.exec(`RENAME TABLE ${quote(table)} TO ${quote(backup)}, ${quote(shadow)} TO ${quote(table)}`)
  } else {
    const life = engine === 'postgres' ? ' ON COMMIT DROP' : ''
    await tx.exec(`CREATE TEMPORARY TABLE ${quote(backup)}${life} AS SELECT * FROM ${quote(table)}`)
    await tx.exec(`DROP TABLE ${quote(table)}`)
    for (const sql of defs.filter(statement => statement.startsWith('CREATE TABLE'))) await tx.exec(sql)
    await tx.exec(`INSERT INTO ${quote(table)} (${columns}) SELECT ${select} FROM ${quote(backup)} original`)
    await restoreCounter(tx, value, table)
    for (const sql of defs.filter(statement => !statement.startsWith('CREATE TABLE'))) await tx.exec(sql)
    if (engine === 'sqlite') await tx.exec(`DROP TABLE temp.${quote(backup)}`)
  }
  if (engine === 'mysql') { await dropMysql(tx, [backup]); await tx.exec('START TRANSACTION') }
}
