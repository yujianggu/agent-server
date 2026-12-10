import { unifiedSkillInstallationSchemaStatements } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'

const installations = 'managed_skill_installations'
const projects = 'managed_project_skill_installations'
const staging = 'managed_skill_installations_v42'
const previous = 'managed_skill_installations_v41'
const fieldsToCopy = ['workspace_id', 'skill_id', 'version_number', 'source', 'source_commit', 'release_request_id',
  'installed_at', 'created_at', 'updated_at', 'created_by_user_id', 'updated_by_user_id']

async function copyInstallations(tx: Transaction, engine: Engine) {
  for (const statement of unifiedSkillInstallationSchemaStatements(engine, staging)) await tx.exec(statement)
  const fields = fieldsToCopy.join(', ')
  await tx.exec(`INSERT INTO ${staging} (id, scope_type, user_id, ${fields})
    SELECT id, 'user', user_id, ${fields} FROM ${installations}`)
  if (engine === 'postgres') {
    // Explicit identity values do not advance a PostgreSQL sequence.
    await tx.exec(`SELECT setval(pg_get_serial_sequence('${staging}', 'id'),
      GREATEST(COALESCE(MAX(id), 0), 1), COALESCE(MAX(id), 0) > 0) FROM ${staging}`)
  }
  await tx.exec(`INSERT INTO ${staging} (scope_type, project_id, ${fields})
    SELECT 'project', project_id, ${fields} FROM ${projects} ORDER BY id`)
}

async function verifyCopies(tx: Transaction, target: string, personal: string) {
  for (const scope of ['user', 'project'] as const) {
    const source = scope === 'user' ? personal : projects
    const fields = scope === 'user' ? ['id', 'user_id', ...fieldsToCopy] : ['project_id', ...fieldsToCopy]
    const equal = fields.map(column => column === 'release_request_id'
      ? '(src.release_request_id = dst.release_request_id OR (src.release_request_id IS NULL AND dst.release_request_id IS NULL))'
      : `src.${column} = dst.${column}`).join(' AND ')
    const mismatch = await tx.rows(`SELECT 1 AS mismatch WHERE
      (SELECT COUNT(*) FROM ${source}) <> (SELECT COUNT(*) FROM ${target} WHERE scope_type = '${scope}')
      OR EXISTS (SELECT 1 FROM ${source} src WHERE NOT EXISTS (
        SELECT 1 FROM ${target} dst WHERE dst.scope_type = '${scope}' AND ${equal}
      ))`)
    if (mismatch.length) throw new Error(`Skill installation migration: ${scope} records failed verification`)
  }
}

export async function migrateSkillInstallations(tx: Transaction, engine: Engine,
  fields: readonly { table_name: string; column_name: string }[]) {
  const tables = new Set(fields.map(field => field.table_name))
  const swapped = fields.some(field => field.table_name === installations && field.column_name === 'scope_type')
  if (swapped) {
    // An atomic MySQL RENAME followed by an atomic DROP may commit before the version marker.
    if (engine !== 'mysql' || tables.has(staging) || tables.has(previous) !== tables.has(projects)) {
      throw new Error('Unexpected v41 skill installation migration state')
    }
    if (tables.has(previous)) {
      await verifyCopies(tx, installations, previous)
      await tx.exec(`DROP TABLE ${previous}, ${projects}`)
    }
    return
  }

  if (tables.has(previous)) throw new Error('Unexpected v41 skill installation backup table')
  if (engine === 'mysql' && tables.has(staging)) {
    // Only the staging copy can be partial before the rename. Both original tables are still authoritative.
    const columns = new Set(fields.filter(field => field.table_name === staging).map(field => field.column_name))
    const expected = ['id', 'scope_type', 'user_id', 'project_id', ...fieldsToCopy]
    if (columns.size !== expected.length || expected.some(column => !columns.has(column))) {
      throw new Error('Unexpected skill installation staging table layout')
    }
    await tx.exec(`DROP TABLE ${staging}`)
  }
  await copyInstallations(tx, engine)
  await verifyCopies(tx, staging, installations)
  if (engine === 'mysql') {
    await tx.exec(`RENAME TABLE ${installations} TO ${previous}, ${staging} TO ${installations}`)
    await tx.exec(`DROP TABLE ${previous}, ${projects}`)
  } else {
    // PostgreSQL and SQLite keep the copy, swap and version update in one transaction.
    await tx.exec(`DROP TABLE ${installations}`)
    await tx.exec(`ALTER TABLE ${staging} RENAME TO ${installations}`)
    await tx.exec(`DROP TABLE ${projects}`)
  }
}
