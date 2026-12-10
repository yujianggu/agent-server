import { schemaTables, sqlitePrivateProjectSchemaStatements } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'

const ownerLookup = `SELECT m.user_id FROM project_memberships m
  WHERE m.workspace_id = p.workspace_id AND m.project_id = p.id AND m.role = 'owner'`
const ownerKey = 'projects_workspace_id_id_owner_user_id_key'
const ownerForeignKey = 'projects_workspace_owner_fkey'
const personalCheck = 'projects_personal_owner_check'
const oldPinKey = 'project_pins_workspace_id_project_id_user_id_fkey'
const pinKey = 'project_pins_project_owner_fkey'

async function verifyLegacyOwners(tx: Transaction) {
  const [problem] = await tx.rows<{ id: string | number }>(`
    SELECT p.id FROM projects p
    LEFT JOIN project_memberships m
      ON m.workspace_id = p.workspace_id AND m.project_id = p.id AND m.role = 'owner'
    WHERE m.user_id IS NULL OR (p.removed_at IS NULL AND NOT m.active)
      OR (p.personal_owner_id IS NOT NULL AND p.personal_owner_id <> m.user_id)
    ORDER BY p.id LIMIT 1`)
  if (problem) {
    throw new Error(`Cannot migrate private projects: project ${problem.id} has no valid legacy owner. Correct its v60 ownership before upgrading.`)
  }
}

async function rebuildSqliteProjectTables(tx: Transaction) {
  // The SQLite schema transaction checks all foreign keys before committing.
  // Replacing the parent with enforcement enabled would cascade to project installations.
  const [setting] = await tx.rows<{ foreign_keys: number }>('PRAGMA foreign_keys')
  if (Number(setting?.foreign_keys) !== 0) throw new Error('Project migration requires a SQLite schema transaction')
  const definitions = sqlitePrivateProjectSchemaStatements()
  for (const table of ['projects', 'project_pins']) {
    const definition = definitions.find(sql => sql.startsWith(`CREATE TABLE "${table}"`))!
    await tx.exec(definition.replace(`CREATE TABLE "${table}"`, `CREATE TABLE "${table}_v61"`))
  }
  const projectColumns = schemaTables.find(table => table.name === 'projects')!.columns.map(column => column.name)
  const selected = projectColumns.map(name => name === 'owner_user_id' ? `(${ownerLookup})` : `p.${name}`)
  await tx.exec(`INSERT INTO projects_v61 (${projectColumns.join(', ')})
    SELECT ${selected.join(', ')} FROM projects p`)
  const pinColumns = schemaTables.find(table => table.name === 'project_pins')!.columns.map(column => column.name)
  await tx.exec(`INSERT INTO project_pins_v61 (${pinColumns.join(', ')})
    SELECT ${pinColumns.map(name => `pin.${name}`).join(', ')} FROM project_pins pin
    JOIN projects_v61 p ON p.workspace_id = pin.workspace_id AND p.id = pin.project_id AND p.owner_user_id = pin.user_id`)
  await tx.exec(`DROP TABLE project_pins;
    DROP TABLE project_memberships;
    DROP TABLE projects;
    ALTER TABLE projects_v61 RENAME TO projects;
    ALTER TABLE project_pins_v61 RENAME TO project_pins;`)
}

const projectOwnershipConstraints = `
  ADD CONSTRAINT ${ownerKey} UNIQUE (workspace_id, id, owner_user_id),
  ADD CONSTRAINT ${ownerForeignKey} FOREIGN KEY (workspace_id, owner_user_id) REFERENCES workspace_memberships (workspace_id, user_id),
  ADD CONSTRAINT ${personalCheck} CHECK (personal_owner_id IS NULL OR personal_owner_id = owner_user_id)`

const newPinConstraint = `ADD CONSTRAINT ${pinKey} FOREIGN KEY (workspace_id, project_id, user_id)
  REFERENCES projects (workspace_id, id, owner_user_id)`

async function removeFormerMemberPins(tx: Transaction) {
  await tx.exec(`DELETE FROM project_pins
    WHERE NOT EXISTS (
      SELECT 1 FROM projects p WHERE p.workspace_id = project_pins.workspace_id
        AND p.id = project_pins.project_id AND p.owner_user_id = project_pins.user_id
    )`)
}

async function migratePostgresProjects(tx: Transaction) {
  await tx.exec('ALTER TABLE projects ADD COLUMN owner_user_id TEXT')
  await tx.exec(`UPDATE projects p SET owner_user_id = (${ownerLookup})`)
  await tx.exec(`ALTER TABLE projects
    ALTER COLUMN owner_user_id SET NOT NULL,
    ADD CONSTRAINT owner_user_id_portable_length CHECK (char_length(owner_user_id) <= 128),
    ${projectOwnershipConstraints}`)
  await removeFormerMemberPins(tx)
  await tx.exec(`ALTER TABLE project_pins DROP CONSTRAINT ${oldPinKey}, ${newPinConstraint}`)
  for (const table of ['projects', 'project_pins']) {
    const columns = table === 'projects' ? ['created_at', 'updated_at', 'removed_at'] : ['created_at', 'updated_at']
    const utcTypes = columns.map(name => `ALTER COLUMN ${name} TYPE TIMESTAMP(3) USING (${name} AT TIME ZONE 'UTC')`)
    await tx.exec(`ALTER TABLE ${table} ${utcTypes.join(', ')},
      ALTER COLUMN created_at SET DEFAULT (clock_timestamp() AT TIME ZONE 'UTC')`)
  }
  await tx.exec('DROP TABLE project_memberships')
}

async function migrateMysqlProjects(tx: Transaction) {
  // DDL commits implicitly. Each ALTER is atomic and its resulting state allows a restart.
  const [column] = await tx.rows<{ nullable: string }>(`SELECT is_nullable AS nullable FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'projects' AND column_name = 'owner_user_id'`)
  if (!column) await tx.exec('ALTER TABLE projects ADD COLUMN owner_user_id VARCHAR(128)')
  if (column?.nullable !== 'NO') {
    await tx.exec(`UPDATE projects p SET owner_user_id = (${ownerLookup})`)
    await tx.exec(`ALTER TABLE projects MODIFY COLUMN owner_user_id VARCHAR(128) NOT NULL, ${projectOwnershipConstraints}`)
  }
  const pinForeignKeys = await tx.rows<{ name: string }>(`SELECT constraint_name AS name
    FROM information_schema.referential_constraints WHERE constraint_schema = DATABASE() AND table_name = 'project_pins'
      AND constraint_name IN ('${oldPinKey}', '${pinKey}')`)
  if (!pinForeignKeys.some(key => key.name === pinKey)) {
    await removeFormerMemberPins(tx)
    await tx.exec(`ALTER TABLE project_pins ${newPinConstraint}`)
  }
  if (pinForeignKeys.some(key => key.name === oldPinKey)) await tx.exec(`ALTER TABLE project_pins DROP FOREIGN KEY ${oldPinKey}`)
  await tx.exec('DROP TABLE project_memberships')
}

export async function migratePrivateProjects(tx: Transaction, engine: Engine) {
  if (engine === 'postgres') await tx.exec('LOCK TABLE projects, project_memberships, project_pins IN ACCESS EXCLUSIVE MODE')
  await verifyLegacyOwners(tx)
  switch (engine) {
    case 'sqlite': return rebuildSqliteProjectTables(tx)
    case 'postgres': return migratePostgresProjects(tx)
    case 'mysql': return migrateMysqlProjects(tx)
  }
}
