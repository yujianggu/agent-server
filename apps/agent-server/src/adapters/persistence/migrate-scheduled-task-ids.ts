import { schemaTables, workspaceRecordIdentitySchemaStatements } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'

const tasks = 'scheduled_tasks'
const runs = 'scheduled_task_runs'
const aliases = 'scheduled_task_legacy_ids'
const originals = [tasks, runs]
const quote = (name: string) => `"${name}"`
const shadow = (name: string) => `v65_next_${name}`
const backup = (name: string) => `v65_data_${name}`

function newTable(name: string) { return schemaTables.find(table => table.name === name)! }

type TableName = (name: string) => string

async function copy(tx: Transaction, source: TableName, destination: TableName) {
  const fromOld = (name: string, type: string) => {
    const value = `original.${quote(name)}`
    return tx.engine === 'postgres' && type === 'instant' ? `${value} AT TIME ZONE 'UTC'` : value
  }
  const taskFields = newTable(tasks).columns
  const taskColumns = taskFields.map(column => quote(column.name)).join(', ')
  await tx.exec(`INSERT INTO ${quote(destination(tasks))} (${taskColumns})
    SELECT ${taskFields.map(({ name, type }) => fromOld(name, type)).join(', ')} FROM ${quote(source(tasks))} original`)
  const [{ count: taskCount } = { count: 0 }] = await tx.rows<{ count: number | string }>(`SELECT COUNT(*) AS count FROM ${quote(source(tasks))}`)
  const [{ count: copiedTasks } = { count: 0 }] = await tx.rows<{ count: number | string }>(`SELECT COUNT(*) AS count FROM ${quote(destination(tasks))}`)
  if (String(taskCount) !== String(copiedTasks)) throw new Error('Cannot migrate unresolved scheduled task')

  const runColumns = newTable(runs).columns.map(column => quote(column.name))
  const runValues = newTable(runs).columns.map(column => column.name === 'task_id'
    ? 'mapped.id' : fromOld(column.name, column.type))
  await tx.exec(`INSERT INTO ${quote(destination(runs))} (${runColumns.join(', ')})
    SELECT ${runValues.join(', ')} FROM ${quote(source(runs))} original
    JOIN ${quote(source(tasks))} old_task ON (old_task.workspace_id, old_task.task_id) =
      (original.workspace_id, original.task_id)
    JOIN ${quote(destination(tasks))} mapped ON (mapped.workspace_id, mapped.id) =
      (old_task.workspace_id, old_task.id)`)
  const [{ count: runCount } = { count: 0 }] = await tx.rows<{ count: number | string }>(`SELECT COUNT(*) AS count FROM ${quote(source(runs))}`)
  const [{ count: copiedRuns } = { count: 0 }] = await tx.rows<{ count: number | string }>(`SELECT COUNT(*) AS count FROM ${quote(destination(runs))}`)
  if (String(runCount) !== String(copiedRuns)) throw new Error('Cannot migrate unresolved scheduled task run')

  const text = (column: string) => `CAST(${quote(column)} AS ${tx.engine === 'mysql' ? 'CHAR' : 'TEXT'})`
  await tx.run(`INSERT INTO ${quote(destination(aliases))}
    (workspace_id, legacy_task_id, task_id, created_at, updated_at, created_by_user_id, updated_by_user_id)
    SELECT workspace_id, LOWER(${text('task_id')}), id, ${fromOld('created_at', 'instant')}, ${fromOld('updated_at', 'instant')},
      created_by_user_id, updated_by_user_id FROM ${quote(source(tasks))} original`)
}

async function rewriteReceipts(tx: Transaction) {
  const jsonId = tx.engine === 'postgres' ? "q.result ->> 'id'" : tx.engine === 'sqlite'
    ? "JSON_EXTRACT(q.result, '$.id')" : "JSON_UNQUOTE(JSON_EXTRACT(q.result, '$.id'))"
  type Receipt = { id: string | number; scope_id: string; operation: 'create-task' | 'run-task';
    result: Record<string, unknown> | null; task_id: string | number }
  const limit = 200
  let after = '0'
  for (;;) {
    const rows = await tx.rows<Receipt>(`SELECT q.id, q.scope_id, q.operation, q.result, old.task_id
      FROM idempotency_requests q JOIN ${quote(aliases)} old ON old.workspace_id = q.workspace_id
        AND old.legacy_task_id = LOWER(CASE WHEN q.operation = 'run-task' THEN q.scope_id ELSE ${jsonId} END)
      WHERE q.id > CAST($1 AS BIGINT) AND q.operation IN ('create-task', 'run-task')
      ORDER BY q.id LIMIT ${limit}`, [after])
    for (const row of rows) {
      const taskId = String(row.task_id)
      const manualRun = row.operation === 'run-task'
      const result = row.result === null ? null : JSON.stringify(manualRun ? row.result : { ...row.result, id: taskId })
      await tx.run('UPDATE idempotency_requests SET scope_id = $2, result = $3 WHERE id = CAST($1 AS BIGINT)',
        [String(row.id), manualRun ? taskId : row.scope_id, result])
    }
    if (rows.length < limit) return
    after = String(rows.at(-1)!.id)
  }
}

async function counters(tx: Transaction) {
  const values = new Map<string, string | null>()
  if (tx.engine === 'postgres') {
    for (const name of originals) {
      const [row] = await tx.rows<{ value: string | number | null }>("SELECT pg_sequence_last_value(pg_get_serial_sequence($1, 'id')::regclass) AS value", [name])
      values.set(name, row?.value == null ? null : String(row.value))
    }
  } else if (tx.engine === 'mysql') {
    const rows = await tx.rows<{ table_name: string; value: string | number | null }>(`SELECT table_name, auto_increment AS value
      FROM information_schema.tables WHERE table_schema = DATABASE()`)
    for (const row of rows) if (originals.includes(row.table_name)) values.set(row.table_name, row.value == null ? null : String(row.value))
  }
  return values
}

async function restoreCounters(tx: Transaction, values: Map<string, string | null>, destination: (name: string) => string) {
  for (const [name, value] of values) {
    const target = destination(name)
    if (tx.engine === 'postgres') {
      await tx.rows(`SELECT setval(pg_get_serial_sequence($1, 'id'), latest) FROM (
        SELECT GREATEST(MAX(id), CAST($2 AS BIGINT)) AS latest FROM ${quote(target)}
      ) previous WHERE latest IS NOT NULL`, [target, value])
    } else if (value !== null && /^[1-9]\d*$/u.test(value)) await tx.exec(`ALTER TABLE ${quote(target)} AUTO_INCREMENT = ${value}`)
  }
}

function definitions(engine: Engine) {
  const selected = schemaTables.filter(table => [tasks, runs, aliases].includes(table.name))
  return workspaceRecordIdentitySchemaStatements(engine, selected.map((table, i) => ({
    ...table, name: engine === 'mysql' ? shadow(table.name) : table.name, constraints: table.constraints.map((key, j) => key.references
      ? { ...key, name: `v65_task_fk_${i}_${j}`, references: { ...key.references, table: engine === 'mysql' && [tasks, runs, aliases].includes(key.references.table) ? shadow(key.references.table) : key.references.table } }
      : key.kind === 'check' ? { ...key, name: `v65_task_ck_${i}_${j}` } : key),
  })))
}

async function dropMysql(tx: Transaction, names: string[]) {
  await tx.exec('SET SESSION foreign_key_checks = 0')
  try { await tx.exec(`DROP TABLE IF EXISTS ${names.map(quote).join(', ')}`) }
  finally { await tx.exec('SET SESSION foreign_key_checks = 1') }
}

export async function migrateScheduledTaskIds(tx: Transaction, engine: Engine, legacySchema: boolean) {
  if (legacySchema) {
    if (engine === 'postgres') await tx.exec(`LOCK TABLE ${originals.map(quote).join(', ')} IN ACCESS EXCLUSIVE MODE`)
    const values = await counters(tx)
    const defs = definitions(engine)
    if (engine === 'mysql') {
      await dropMysql(tx, [...originals, aliases].map(shadow))
      for (const sql of defs.filter(statement => statement.startsWith('CREATE TABLE'))) await tx.exec(sql)
      await copy(tx, name => name, shadow)
      await restoreCounters(tx, values, shadow)
      for (const sql of defs.filter(statement => !statement.startsWith('CREATE TABLE'))) await tx.exec(sql)
      await tx.exec(`RENAME TABLE ${[...originals.map(name => `${quote(name)} TO ${quote(backup(name))}`), ...[...originals, aliases].map(name => `${quote(shadow(name))} TO ${quote(name)}`)].join(', ')}`)
    } else {
      const life = engine === 'postgres' ? ' ON COMMIT DROP' : ''
      for (const name of originals) await tx.exec(`CREATE TEMPORARY TABLE ${quote(backup(name))}${life} AS SELECT * FROM ${quote(name)}`)
      if (engine === 'postgres') await tx.exec(`DROP TABLE ${originals.map(quote).join(', ')}`)
      else for (const name of [...originals].reverse()) await tx.exec(`DROP TABLE ${quote(name)}`)
      for (const sql of defs.filter(statement => statement.startsWith('CREATE TABLE'))) await tx.exec(sql)
      await copy(tx, backup, name => name)
      await restoreCounters(tx, values, name => name)
      for (const sql of defs.filter(statement => !statement.startsWith('CREATE TABLE'))) await tx.exec(sql)
      if (engine === 'sqlite') for (const name of originals) await tx.exec(`DROP TABLE temp.${quote(backup(name))}`)
    }
  }
  if (engine === 'mysql') { await dropMysql(tx, originals.map(backup)); await tx.exec('START TRANSACTION') }
  await rewriteReceipts(tx)
}
