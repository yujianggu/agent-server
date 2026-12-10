import { repositoryInstallationSchemaStatements, systemSkillInstallationSchemaStatements, systemSkillSeedStatements } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'

const installations = 'managed_skill_installations'
const installationColumns = ['id', 'workspace_id', 'scope_type', 'user_id', 'project_id', 'skill_id', 'version_number',
  'source', 'source_commit', 'release_request_id', 'installed_at', 'created_at', 'updated_at', 'created_by_user_id', 'updated_by_user_id']
const columns = installationColumns.join(', ')
type Field = { table_name: string; column_name: string; is_required: number }

async function verifyCopy(tx: Transaction, original: string, copy: string) {
  // EXCEPT compares every persisted field, including NULLs. The preserved primary key makes each row distinct.
  const mismatch = await tx.rows(`SELECT 1 AS mismatch WHERE
    (SELECT COUNT(*) FROM ${original}) <> (SELECT COUNT(*) FROM ${copy})
    OR EXISTS (SELECT ${columns} FROM ${original} EXCEPT SELECT ${columns} FROM ${copy})`)
  if (mismatch.length) throw new Error('System skill migration: original installations failed verification')
}

// Both migrations retain every pre-v43 column and primary key while replacing the table's constraints.
export async function migrateInstallationTable(tx: Transaction, engine: Engine, fields: readonly Field[], version: 43 | 46) {
  const staging = `${installations}_v${version}`
  const previous = `${installations}_v${version - 1}_backup`
  const changedColumn = version === 43 ? 'workspace_id' : 'skill_id'
  const create = version === 43 ? systemSkillInstallationSchemaStatements : repositoryInstallationSchemaStatements
  const hasBackup = fields.some(field => field.table_name === previous)
  const staged = fields.filter(field => field.table_name === staging)
  const changed = fields.find(field => field.table_name === installations && field.column_name === changedColumn)
  if (!changed) throw new Error('Missing installation column: ' + changedColumn)
  if (!Number(changed.is_required)) {
    // MySQL can commit the RENAME or DROP before recording the new version. The copied table is already in place.
    if (engine !== 'mysql' || staged.length) throw new Error('Unexpected skill installation migration state')
    if (hasBackup) {
      await verifyCopy(tx, previous, installations)
      await tx.exec(`DROP TABLE ${previous}`)
    }
    return
  }
  if (hasBackup) throw new Error('Unexpected skill installation backup table')
  if (staged.length) {
    const extraColumns = version === 43 ? ['_skill_installation_system_key'] : ['repository_item_id', '_skill_install_system_key']
    const expected = [...installationColumns, ...extraColumns]
    if (engine !== 'mysql' || staged.length !== expected.length || !expected.every(column => staged.some(field => field.column_name === column))
      || !staged.some(field => field.column_name === changedColumn && !Number(field.is_required))) {
      throw new Error('Unexpected system skill migration staging table')
    }
    await tx.exec(`DROP TABLE ${staging}`)
  }
  if (engine === 'postgres') await tx.exec(`LOCK TABLE ${installations} IN ACCESS EXCLUSIVE MODE`)
  for (const sql of create(engine, staging)) await tx.exec(sql)
  await tx.exec(`INSERT INTO ${staging} (${columns}) SELECT ${columns} FROM ${installations}`)
  await verifyCopy(tx, installations, staging)
  if (engine === 'postgres') {
    await tx.exec(`SELECT setval(pg_get_serial_sequence('${staging}', 'id'),
      GREATEST(COALESCE(MAX(id), 0), 1), COALESCE(MAX(id), 0) > 0) FROM ${staging}`)
  }
  if (engine === 'mysql') {
    await tx.exec(`RENAME TABLE ${installations} TO ${previous}, ${staging} TO ${installations}`)
    await verifyCopy(tx, previous, installations)
    await tx.exec(`DROP TABLE ${previous}`)
  } else {
    await tx.exec(`DROP TABLE ${installations}`)
    await tx.exec(`ALTER TABLE ${staging} RENAME TO ${installations}`)
  }
}

export async function ensureSystemSkillInstallations(tx: Transaction, engine: Engine) {
  for (const sql of systemSkillSeedStatements(engine)) await tx.exec(sql)
}
