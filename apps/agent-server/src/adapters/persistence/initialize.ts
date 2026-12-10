import { businessDashboardPinSchemaStatements, businessDashboardSchemaStatements, dataDictionarySchemaStatements, homeWorkItemSchemaStatements, managedPluginSchemaStatements,
  managedSkillSchemaStatements, projectSkillSchemaStatements, schemaStatements, schemaTables, schemaTablesV41, schemaTablesV42,
  schemaTablesV43, schemaTablesV44, schemaTablesV45, schemaTablesV46, schemaTablesV47, schemaTablesV49, schemaTablesV50, schemaTablesV51, schemaTablesV52, schemaTablesV53, schemaTablesV56, schemaTablesV57, schemaTablesV59, workDirectorySchemaStatements, workDirectorySeedStatements, projectRootDirectorySeedStatement, skillInstallGitSchemaStatements, repositorySnapshotSchemaStatements, schemaVersion, skillMarketCategorySchemaStatements, skillTableRenamesV50 } from '../../../schema/index.mjs'
import { schemaTablesV60, schemaTablesV61, schemaTablesV62, schemaTablesV63, schemaTablesV64, schemaTablesV65 } from '../../../schema/index.mjs'
import type { Database, Engine, Transaction } from './database.js'
import { ensureSystemSkillInstallations, migrateInstallationTable } from './migrate-system-skill-installations.js'
import { migrateSkillInstallations } from './migrate-skill-installations.js'
import { migrateSkillMarketCategories } from './migrate-skill-market-categories.js'
import { migrateMarketSources } from './migrate-market-sources.js'
import { frozenSkillListings, legacySkillListings, mergeSkillMarketItems } from './migrate-skill-market-items.js'
import { migrateUserProfiles } from './migrate-user-profiles.js'
import { migrateAuthIdentities } from './migrate-auth-identities.js'
import { renameManagedSkillTables } from './migrate-managed-skill-table-names.js'
import { migratePrivateProjects } from './migrate-private-projects.js'
import { migrateConversationIds } from './migrate-conversation-ids.js'
import { migrateExpertIds } from './migrate-expert-ids.js'
import { migrateLibraryIds } from './migrate-library-ids.js'
import { migrateDashboardIds } from './migrate-dashboard-ids.js'
import { migrateScheduledTaskIds } from './migrate-scheduled-task-ids.js'
import { migrateSkillInstallGitOperationIds } from './migrate-skill-install-git-operation-ids.js'
import { migrateV66RecordIds } from './migrate-v66-record-ids.js'
import { ensureAllOfficialMarketSources } from './official-market-sources.js'

const numericReferenceColumns = new Set(['project_id', 'removed_project_id', 'conversation_id', 'expert_id', 'default_expert_id',
  'source_id', 'space_id', 'item_id', 'version_id', 'library_space_id', 'library_version_id', 'resource_id',
  'folder_id', 'report_id', 'task_id', 'work_item_id', 'repository_item_id'])
const obsoleteLibraryIds = new Map([
  ['library_sources', 'source_id'], ['library_spaces', 'space_id'], ['library_items', 'item_id'], ['library_item_versions', 'version_id'],
])
const obsoleteWorkspaceRecordIds = new Map([
  ['business_dashboard_folders', 'folder_id'], ['business_dashboard_reports', 'report_id'],
  ['scheduled_tasks', 'task_id'], ['skill_install_git_operations', 'operation_id'],
])
const obsoleteV66RecordIds = new Map([
  ['home_work_items', 'work_item_id'], ['expert_folders', 'folder_id'], ['market_items', 'item_id'],
])

type Field = {
  table_name: string
  column_name: string
  is_primary: number
  generated_bigint: number
  signed_bigint: number
  is_required: number
}

export class DisplayNameMigrationError extends Error {}

function incompatible(reason: string): never {
  throw new Error(`Incompatible database schema (${reason}). Configure an empty database for schema v${schemaVersion}. Existing data has not been migrated.`)
}

function inventoryQuery(engine: Engine): string {
  if (engine === 'sqlite') {
    // INTEGER PRIMARY KEY aliases the signed 64-bit rowid only when SQLite
    // has no separate PK index (excludes WITHOUT ROWID and inline DESC).
    return `SELECT t.name AS table_name, c.name AS column_name, c.pk AS is_primary, c."notnull" AS is_required,
        (c.type = 'INTEGER') AS signed_bigint,
        CASE WHEN c.pk = 1 AND c.type = 'INTEGER' AND NOT EXISTS (
          SELECT 1 FROM pragma_index_list(t.name) WHERE origin = 'pk'
        ) THEN 1 ELSE 0 END AS generated_bigint
      FROM main.sqlite_schema t LEFT JOIN pragma_table_xinfo(t.name) c ON TRUE
      WHERE t.type IN ('table', 'view') AND t.name NOT GLOB 'sqlite_*'`
  }
  if (engine === 'mysql') {
    return `SELECT table_name AS table_name, column_name AS column_name, (column_key = 'PRI') AS is_primary, (is_nullable = 'NO') AS is_required,
        (data_type = 'bigint' AND column_type NOT LIKE '%unsigned%') AS signed_bigint,
        (data_type = 'bigint' AND column_type NOT LIKE '%unsigned%' AND extra LIKE '%auto_increment%') AS generated_bigint
      FROM information_schema.columns WHERE table_schema = DATABASE()`
  }
  return `SELECT t.relname AS table_name, a.attname AS column_name, a.attnotnull::integer AS is_required,
      (a.atttypid = 'pg_catalog.int8'::regtype)::integer AS signed_bigint,
      CASE WHEN a.attnum = ANY(pk.conkey) THEN 1 ELSE 0 END AS is_primary,
      CASE WHEN a.atttypid = 'pg_catalog.int8'::regtype AND a.attidentity IN ('a', 'd') THEN 1 ELSE 0 END AS generated_bigint
    FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
    LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_constraint pk ON pk.conrelid = t.oid AND pk.contype = 'p'
    WHERE n.nspname = current_schema() AND t.relkind IN ('r', 'p', 'v', 'm', 'f')`
}

function verifyInstalled(fields: Field[], tables = schemaTablesV59): void {
  for (const table of tables) {
    const columns = fields.filter(field => field.table_name === table.name)
    const primary = columns.filter(field => Number(field.is_primary) > 0)
    if (primary.length !== 1 || primary[0]?.column_name !== 'id') incompatible(`expected ${table.name}.id primary key`)
    if (Number(primary[0].generated_bigint) !== 1) incompatible(`expected generated signed bigint ${table.name}.id`)
    const byName = new Map(columns.map(field => [field.column_name, field]))
    for (const { name, type } of table.columns) {
      const column = byName.get(name)
      if (!column) incompatible(`missing ${table.name}.${name}`)
      if (type === 'bigint' && numericReferenceColumns.has(name) && Number(column.signed_bigint) !== 1) {
        incompatible(`expected signed bigint ${table.name}.${name}`)
      }
    }
  }
  if ([schemaTables, schemaTablesV60, schemaTablesV61, schemaTablesV62, schemaTablesV63, schemaTablesV64, schemaTablesV65].includes(tables)
      && fields.some(field => field.table_name === 'projects' && field.column_name === 'project_id')) {
    incompatible('unexpected projects.project_id')
  }
  if ([schemaTables, schemaTablesV61, schemaTablesV62, schemaTablesV63, schemaTablesV64, schemaTablesV65].includes(tables)) {
    if (fields.some(field => field.table_name === 'project_memberships')) incompatible('unexpected project_memberships')
    const owner = fields.find(field => field.table_name === 'projects' && field.column_name === 'owner_user_id')
    if (Number(owner?.is_required) !== 1) incompatible('expected required projects.owner_user_id')
  }
  if ([schemaTables, schemaTablesV62, schemaTablesV63, schemaTablesV64, schemaTablesV65].includes(tables)
      && fields.some(field => field.table_name === 'conversations' && field.column_name === 'conversation_id')) {
    incompatible('unexpected conversations.conversation_id')
  }
  if ([schemaTables, schemaTablesV63, schemaTablesV64, schemaTablesV65].includes(tables)
      && fields.some(field => field.table_name === 'experts' && field.column_name === 'expert_id')) {
    incompatible('unexpected experts.expert_id')
  }
  if ([schemaTables, schemaTablesV64, schemaTablesV65].includes(tables)) {
    const obsolete = fields.find(field => field.column_name === obsoleteLibraryIds.get(field.table_name))
    if (obsolete) incompatible(`unexpected ${obsolete.table_name}.${obsolete.column_name}`)
  }
  if (tables === schemaTables || tables === schemaTablesV65) {
    const obsolete = fields.find(field => field.column_name === obsoleteWorkspaceRecordIds.get(field.table_name))
    if (obsolete) incompatible(`unexpected ${obsolete.table_name}.${obsolete.column_name}`)
  }
  if (tables === schemaTables) {
    const obsolete = fields.find(field => field.column_name === obsoleteV66RecordIds.get(field.table_name))
    if (obsolete) incompatible(`unexpected ${obsolete.table_name}.${obsolete.column_name}`)
  }
  const project = fields.find(field => field.table_name === 'conversations' && field.column_name === 'project_id')
  if (Number(project?.is_required) !== 1) incompatible('expected required conversations.project_id')
}

async function installPackageTables(tx: Transaction, engine: Engine, fields: Field[],
  family: 'managed_skill' | 'managed_plugin' | 'home_work_item' | 'business_dashboard' | 'managed_project_skill' | 'skill_market' | 'repository_skill' | 'data_dictionary' | 'skill_install_git' | 'server_work_directories', statements: string[]) {
  if (engine === 'mysql') {
    // MySQL commits DDL implicitly. A restart can complete a partially applied migration.
    const tables = new Set(fields.map(field => field.table_name))
    const indexes = await tx.rows<{ index_name: string }>(`SELECT DISTINCT index_name AS index_name FROM information_schema.statistics
      WHERE table_schema = DATABASE() AND LEFT(table_name, $1) = $2`, [family.length, family])
    const constraints = await tx.rows<{ constraint_name: string }>(`SELECT constraint_name AS constraint_name FROM information_schema.table_constraints
      WHERE constraint_schema = DATABASE() AND LEFT(table_name, $1) = $2`, [family.length, family])
    const existing = new Set([...indexes.map(row => row.index_name), ...constraints.map(row => row.constraint_name), ...tables])
    for (const statement of statements) {
      const object = /(?:^CREATE TABLE|^CREATE INDEX|ADD CONSTRAINT) `([^\x60]+)`/.exec(statement)?.[1]
      if (!object || !existing.has(object)) await tx.exec(statement)
    }
  } else {
    await tx.exec(statements.join('\n'))
  }
}

async function advanceVersion(tx: Transaction, from: number, to: number) {
  await tx.run(`UPDATE schema_migrations SET version = $1, updated_at = $2::timestamptz, updated_by_user_id = 'system'
    WHERE version = $3`, [to, new Date(), from])
}

async function migrateUniqueDisplayNames(tx: Transaction, engine: Engine) {
  const [duplicate] = await tx.rows('SELECT 1 FROM users GROUP BY display_name HAVING COUNT(*) > 1 LIMIT 1')
  if (duplicate) throw new DisplayNameMigrationError('Cannot upgrade the database. Resolve duplicate users.display_name values first.')
  if (engine === 'mysql') {
    // The ALTER is atomic, but it can commit before the version update.
    const indexes = await tx.rows<{ column_name: string; non_unique: number; sub_part: number | null }>(`
      SELECT column_name, non_unique, sub_part FROM information_schema.statistics
      WHERE table_schema = DATABASE() AND table_name = 'users' AND index_name = 'users_display_name_key'
    `)
    if (indexes.length === 0) {
      const [tooLong] = await tx.rows('SELECT 1 FROM users WHERE CHAR_LENGTH(display_name) > 255 LIMIT 1')
      if (tooLong) throw new DisplayNameMigrationError('Cannot upgrade the database. Shorten users.display_name values longer than 255 characters.')
      await tx.exec(`ALTER TABLE users
        MODIFY COLUMN display_name VARCHAR(255) NOT NULL DEFAULT '',
        ADD UNIQUE INDEX users_display_name_key (display_name)`)
    } else if (indexes.length !== 1 || indexes[0]?.column_name !== 'display_name'
      || Number(indexes[0].non_unique) !== 0 || indexes[0].sub_part !== null) {
      throw new DisplayNameMigrationError('Cannot upgrade the database. users_display_name_key must uniquely index the full display name.')
    }
  } else {
    await tx.exec('CREATE UNIQUE INDEX users_display_name_key ON users (display_name)')
  }
  await advanceVersion(tx, 35, 36)
}

async function installedVersion(tx: Transaction, fields: Field[]): Promise<number | undefined> {
  if (!fields.some(field => field.table_name === 'schema_migrations' && field.column_name === 'version')) {
    incompatible('missing schema_migrations.version')
  }
  const versions = await tx.rows<{ version: number }>('SELECT version FROM schema_migrations')
  return versions.length === 1 ? versions[0]?.version : undefined
}

async function prepareLegacyInstalled(tx: Transaction, engine: Engine, fields: Field[]): Promise<void> {
  const version = await installedVersion(tx, fields)
  if (version === 59) {
    verifyInstalled(fields)
    return ensureSystemSkillInstallations(tx, engine)
  }
  if (version === 58) verifyInstalled(fields)
  else await migrateToV58(tx, engine, fields, version)
  await tx.exec(projectRootDirectorySeedStatement(engine))
  await advanceVersion(tx, 58, 59)
  await ensureSystemSkillInstallations(tx, engine)
}

async function migrateToV58(tx: Transaction, engine: Engine, fields: Field[], version: number | undefined) {
  if (version !== 57) {
    if (version !== 56) {
      await migrateToV56(tx, engine, fields, version)
      fields = await tx.rows<Field>(inventoryQuery(engine))
    }
    verifyInstalled(fields, schemaTablesV56)
    await migrateAuthIdentities(tx, engine, fields.some(field => field.table_name === 'auth_identity_providers'))
    verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)), schemaTablesV57)
    await advanceVersion(tx, 56, 57)
    fields = await tx.rows<Field>(inventoryQuery(engine))
  }
  verifyInstalled(fields, schemaTablesV57)
  await migrateUserProfiles(tx, engine)
  verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)))
  await advanceVersion(tx, 57, 58)
}

async function migrateToV56(tx: Transaction, engine: Engine, fields: Field[], version: number | undefined) {
  if (version !== 55) {
    if (version !== 53 && version !== 54) {
      await migrateToV53(tx, engine, fields, version)
      fields = await tx.rows<Field>(inventoryQuery(engine))
    }
    verifyInstalled(fields, schemaTablesV53)
    // The v54 column may already be absent if MySQL committed the DDL before the marker.
    if (fields.some(field => field.table_name === 'server_work_directories' && field.column_name === 'write_token')) {
      await tx.exec('ALTER TABLE server_work_directories DROP COLUMN write_token')
    }
    await advanceVersion(tx, version === 54 ? 54 : 53, 55)
  }
  verifyInstalled(fields, schemaTablesV53)
  await allowRepeatedWorkDirectoryTypes(tx, engine)
  await ensureSystemSkillInstallations(tx, engine)
  await advanceVersion(tx, 55, 56)
}

async function allowRepeatedWorkDirectoryTypes(tx: Transaction, engine: Engine) {
  if (engine === 'postgres') {
    await tx.exec('ALTER TABLE server_work_directories DROP CONSTRAINT IF EXISTS server_work_directories_code_key')
  } else if (engine === 'mysql') {
    const [index] = await tx.rows(`SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE()
      AND table_name = 'server_work_directories' AND index_name = 'server_work_directories_code_key'`)
    if (index) await tx.exec('ALTER TABLE server_work_directories DROP INDEX server_work_directories_code_key')
  } else {
    // SQLite implements inline UNIQUE with an undeletable autoindex. Copy IDs and audit stamps verbatim.
    await tx.exec('ALTER TABLE server_work_directories RENAME TO v55_server_work_directories')
    await tx.exec(workDirectorySchemaStatements(engine).join('\n'))
    const columns = 'id, dir_type_code, directory_path, created_at, updated_at, created_by_user_id, updated_by_user_id'
    await tx.exec(`INSERT INTO server_work_directories (${columns}) SELECT ${columns} FROM v55_server_work_directories`)
    await tx.exec('DROP TABLE v55_server_work_directories')
  }
}

async function migrateToV53(tx: Transaction, engine: Engine, fields: Field[], version: number | undefined) {
  if (version !== 52) {
    if (version !== 51) {
      await migrateToV51(tx, engine, fields, version)
      fields = await tx.rows<Field>(inventoryQuery(engine))
    }
    verifyInstalled(fields, schemaTablesV51)
    await installPackageTables(tx, engine, fields, 'skill_install_git', skillInstallGitSchemaStatements(engine))
    fields = await tx.rows<Field>(inventoryQuery(engine))
    verifyInstalled(fields, schemaTablesV52)
    await advanceVersion(tx, 51, 52)
  }
  verifyInstalled(fields, schemaTablesV52)
  await installPackageTables(tx, engine, fields, 'server_work_directories', workDirectorySchemaStatements(engine))
  for (const statement of workDirectorySeedStatements(engine)) await tx.exec(statement)
  verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)), schemaTablesV53)
  await advanceVersion(tx, 52, 53)
}

async function migrateToV51(tx: Transaction, engine: Engine, fields: Field[], version: number | undefined) {
  if (version !== 50) {
    if (version !== 49) {
      await migrateToV49(tx, engine, fields, version)
      fields = await tx.rows<Field>(inventoryQuery(engine))
    }
    // MySQL may have already committed the renames while the marker still reads 49.
    const names = new Map(skillTableRenamesV50)
    verifyInstalled(fields.map(field => ({ ...field, table_name: names.get(field.table_name) ?? field.table_name })), schemaTablesV50)
    await renameManagedSkillTables(tx, engine, new Set(fields.map(field => field.table_name)))
    fields = await tx.rows<Field>(inventoryQuery(engine))
    verifyInstalled(fields, schemaTablesV50)
    await advanceVersion(tx, 49, 50)
  } else {
    const freezePending = fields.some(field => field.table_name === legacySkillListings)
    const previous = engine === 'mysql' && !freezePending
      ? fields.map(field => field.table_name === frozenSkillListings ? { ...field, table_name: legacySkillListings } : field)
      : fields
    const droppedListings = engine === 'mysql' && !previous.some(field => field.table_name === legacySkillListings)
    verifyInstalled(previous, droppedListings ? schemaTablesV51 : schemaTablesV50)
  }
  await mergeSkillMarketItems(tx, engine, fields)
  verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)), schemaTablesV51)
  await ensureSystemSkillInstallations(tx, engine)
  await advanceVersion(tx, 50, 51)
}

async function migrateToV49(tx: Transaction, engine: Engine, fields: Field[], version: number | undefined) {
  if (version !== 48) {
    if (version !== 47) {
      if (version !== 46) {
        await migrateToV46(tx, engine, fields, version)
        fields = await tx.rows<Field>(inventoryQuery(engine))
      }
      verifyInstalled(fields, schemaTablesV46)
      await migrateSkillInstallHistory(tx, engine, fields)
      fields = await tx.rows<Field>(inventoryQuery(engine))
      verifyInstalled(fields, schemaTablesV47)
      await advanceVersion(tx, 46, 47)
    }
    verifyInstalled(fields, schemaTablesV47)
    await installPackageTables(tx, engine, fields, 'data_dictionary', dataDictionarySchemaStatements(engine))
    fields = await tx.rows<Field>(inventoryQuery(engine))
    verifyInstalled(fields, schemaTablesV49)
    await advanceVersion(tx, 47, 48)
  }
  if (fields.some(field => field.table_name === 'managed_skill_spaces' && field.column_name === 'draft_branch')) {
    // MySQL can commit this DDL before the schema marker update.
    await tx.exec('ALTER TABLE managed_skill_spaces DROP COLUMN draft_branch')
    fields = await tx.rows<Field>(inventoryQuery(engine))
  }
  verifyInstalled(fields, schemaTablesV49)
  await ensureSystemSkillInstallations(tx, engine)
  await advanceVersion(tx, 48, 49)
}

async function migrateSkillInstallHistory(tx: Transaction, engine: Engine, fields: Field[]) {
  const table = 'managed_skill_versions'
  const column = 'first_installed_at'
  // MySQL may have committed the column addition before updating the schema marker.
  if (!fields.some(field => field.table_name === table && field.column_name === column)) {
    const type = { postgres: 'TIMESTAMPTZ(3)', mysql: 'DATETIME(3)', sqlite: 'INTEGER' }[engine]
    await tx.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }
  await tx.run(`UPDATE managed_skill_versions SET first_installed_at = (
    SELECT MIN(i.installed_at) FROM managed_skill_installations i
    WHERE i.skill_id = managed_skill_versions.skill_id AND i.version_number = managed_skill_versions.version_number
      AND i.scope_type IN ('user', 'project') AND i.source IN ('mine', 'market')
  ) WHERE first_installed_at IS NULL`)
}

async function migrateToV46(tx: Transaction, engine: Engine, fields: Field[], version: number | undefined) {
  if (version !== 45) {
    if (version === 44) verifyInstalled(fields, schemaTablesV44)
    else await migrateToV44(tx, engine, fields, version)
    await migrateMarketSources(tx, engine)
    fields = await tx.rows<Field>(inventoryQuery(engine))
    verifyInstalled(fields, schemaTablesV45)
    await advanceVersion(tx, 44, 45)
  } else {
    verifyInstalled(fields, schemaTablesV45)
  }
  await installPackageTables(tx, engine, fields, 'repository_skill', repositorySnapshotSchemaStatements(engine))
  await migrateInstallationTable(tx, engine, fields, 46)
  await advanceVersion(tx, 45, 46)
}

async function migrateToV44(tx: Transaction, engine: Engine, fields: Field[], version: number | undefined) {
  if (version !== 43) {
    if (version !== 42) {
      await migrateToV42(tx, engine, fields, version)
      fields = await tx.rows<Field>(inventoryQuery(engine))
    }
    verifyInstalled(fields, schemaTablesV42)
    await migrateInstallationTable(tx, engine, fields, 43)
    await ensureSystemSkillInstallations(tx, engine)
    fields = await tx.rows<Field>(inventoryQuery(engine))
    verifyInstalled(fields, schemaTablesV43)
    await advanceVersion(tx, 42, 43)
  } else {
    verifyInstalled(fields, schemaTablesV43)
    await ensureSystemSkillInstallations(tx, engine)
  }
  await installPackageTables(tx, engine, fields, 'skill_market', skillMarketCategorySchemaStatements(engine))
  await migrateSkillMarketCategories(tx, engine)
  verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)), schemaTablesV44)
  await advanceVersion(tx, 43, 44)
}

async function migrateToV42(tx: Transaction, engine: Engine, fields: Field[], version: number | undefined) {
  if (version !== 41) {
    const v40Tables = schemaTablesV41.filter(table => table.name !== 'managed_project_skill_installations')
    if (version === 40) verifyInstalled(fields, v40Tables)
    else await migrateToV40(tx, engine, fields, version, v40Tables)
    await installPackageTables(tx, engine, fields, 'managed_project_skill', projectSkillSchemaStatements(engine))
    fields = await tx.rows<Field>(inventoryQuery(engine))
    verifyInstalled(fields, schemaTablesV41)
    await advanceVersion(tx, 40, 41)
  }
  const swapped = fields.some(field => field.table_name === 'managed_skill_installations' && field.column_name === 'scope_type')
  verifyInstalled(fields, swapped ? schemaTablesV42 : schemaTablesV41)
  await migrateSkillInstallations(tx, engine, fields)
  verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)), schemaTablesV42)
  await advanceVersion(tx, 41, 42)
}

async function migrateToV40(tx: Transaction, engine: Engine, fields: Field[], version: number | undefined, v40Tables: typeof schemaTables) {
  if (version === 39) {
    verifyInstalled(fields, v40Tables.filter(table => table.name !== 'business_dashboard_pins'))
    await installPackageTables(tx, engine, fields, 'business_dashboard', businessDashboardPinSchemaStatements(engine))
    verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)), v40Tables)
    await advanceVersion(tx, 39, 40)
    return
  }
  if (version !== 34 && version !== 35 && version !== 36 && version !== 37 && version !== 38) incompatible('unexpected or missing version')

  const v38Tables = v40Tables.filter(table => !table.name.startsWith('business_dashboard_'))
  const v37Tables = v38Tables.filter(table => table.name !== 'home_work_items')
  const priorTables = v37Tables.filter(table => !table.name.startsWith('managed_plugin'))
  if (version === 34) {
    verifyInstalled(fields, priorTables.filter(table => !table.name.startsWith('managed_skill')))
    await installPackageTables(tx, engine, fields, 'managed_skill', managedSkillSchemaStatements(engine))
    verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)), priorTables)
    await advanceVersion(tx, 34, 35)
  } else {
    verifyInstalled(fields, version === 38 ? v38Tables : version === 37 ? v37Tables : priorTables)
  }
  if (version <= 35) await migrateUniqueDisplayNames(tx, engine)

  if (version <= 36) {
    await installPackageTables(tx, engine, fields, 'managed_plugin', managedPluginSchemaStatements(engine))
    verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)), v37Tables)
    await advanceVersion(tx, 36, 37)
  }
  if (version <= 37) {
    await installPackageTables(tx, engine, fields, 'home_work_item', homeWorkItemSchemaStatements(engine))
    verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)), v38Tables)
    await advanceVersion(tx, 37, 38)
  }
  await installPackageTables(tx, engine, fields, 'business_dashboard', businessDashboardSchemaStatements(engine))
  verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)), v40Tables)
  await advanceVersion(tx, 38, 40)
}

async function prepare(tx: Transaction, engine: Engine): Promise<void> {
  let fields = await tx.rows<Field>(inventoryQuery(engine))
  if (fields.length) {
    let version = await installedVersion(tx, fields)
    if (version === 60) {
      // MySQL can commit the final DROP TABLE before writing the version marker.
      if (engine !== 'mysql' || fields.some(field => field.table_name === 'project_memberships')) {
        verifyInstalled(fields, schemaTablesV60)
        await migratePrivateProjects(tx, engine)
      }
      fields = await tx.rows<Field>(inventoryQuery(engine))
      verifyInstalled(fields, schemaTablesV61)
      await advanceVersion(tx, 60, 61)
      version = 61
    }
    if (version === 61) {
      const legacyParent = fields.some(field => field.table_name === 'conversations' && field.column_name === 'conversation_id')
      verifyInstalled(fields, engine === 'mysql' && !legacyParent ? schemaTablesV62 : schemaTablesV61)
      await migrateConversationIds(tx, engine, legacyParent)
      fields = await tx.rows<Field>(inventoryQuery(engine))
      verifyInstalled(fields, schemaTablesV62)
      await advanceVersion(tx, 61, 62)
      version = 62
    }
    if (version === 62) {
      const legacySchema = fields.some(field => field.table_name === 'experts' && field.column_name === 'expert_id')
      verifyInstalled(fields, engine === 'mysql' && !legacySchema ? schemaTablesV63 : schemaTablesV62)
      await migrateExpertIds(tx, engine, legacySchema)
      fields = await tx.rows<Field>(inventoryQuery(engine))
      verifyInstalled(fields, schemaTablesV63)
      await advanceVersion(tx, 62, 63)
      version = 63
    }
    if (version === 63) {
      const legacySchema = fields.some(field => field.table_name === 'library_sources' && field.column_name === 'source_id')
      verifyInstalled(fields, engine === 'mysql' && !legacySchema ? schemaTablesV64 : schemaTablesV63)
      await migrateLibraryIds(tx, engine, legacySchema)
      fields = await tx.rows<Field>(inventoryQuery(engine))
      verifyInstalled(fields, schemaTablesV64)
      await advanceVersion(tx, 63, 64)
      version = 64
    }
    if (version === 64) {
      const dashboardLegacy = fields.some(field => field.table_name === 'business_dashboard_folders' && field.column_name === 'folder_id')
      const taskLegacy = fields.some(field => field.table_name === 'scheduled_tasks' && field.column_name === 'task_id')
      const gitLegacy = fields.some(field => field.table_name === 'skill_install_git_operations' && field.column_name === 'operation_id')
      if (engine === 'mysql') {
        // Each atomic rename can commit before the version marker. Validate the table families at their installed version.
        const canonical = new Set([
          ...(!dashboardLegacy ? ['business_dashboard_folders', 'business_dashboard_reports', 'business_dashboard_pins', 'business_dashboard_legacy_ids'] : []),
          ...(!taskLegacy ? ['scheduled_tasks', 'scheduled_task_runs', 'scheduled_task_legacy_ids'] : []),
          ...(!gitLegacy ? ['skill_install_git_operations'] : []),
        ])
        verifyInstalled(fields, [...schemaTablesV64.filter(table => !canonical.has(table.name)),
          ...schemaTablesV65.filter(table => canonical.has(table.name))])
      } else verifyInstalled(fields, schemaTablesV64)
      await migrateDashboardIds(tx, engine, dashboardLegacy)
      await migrateScheduledTaskIds(tx, engine, taskLegacy)
      await migrateSkillInstallGitOperationIds(tx, engine, gitLegacy)
      fields = await tx.rows<Field>(inventoryQuery(engine))
      verifyInstalled(fields, schemaTablesV65)
      await advanceVersion(tx, 64, 65)
      version = 65
    }
    if (version === 65) {
      const legacySchema = fields.some(field => field.column_name === obsoleteV66RecordIds.get(field.table_name))
      verifyInstalled(fields, engine === 'mysql' && !legacySchema ? schemaTables : schemaTablesV65)
      await migrateV66RecordIds(tx, legacySchema)
      fields = await tx.rows<Field>(inventoryQuery(engine))
      verifyInstalled(fields, schemaTables)
      await advanceVersion(tx, 65, 66)
      version = 66
    }
    if (version !== schemaVersion) incompatible(`expected schema version ${schemaVersion}`)
    verifyInstalled(fields, schemaTables)
    await ensureSystemSkillInstallations(tx, engine)
  } else {
    const statements = schemaStatements(engine)
    if (engine === 'mysql') {
      // MySQL DDL commits implicitly. Only write the version after every DDL statement succeeds.
      for (const statement of statements) await tx.exec(statement)
    } else {
      await tx.exec(statements.join('\n'))
    }
  }
}

async function initializeSchema(database: Database, engine: Engine, prepareSchema: (tx: Transaction, engine: Engine) => Promise<void>): Promise<void> {
  const prepareAndSeed = async (tx: Transaction) => {
    await prepareSchema(tx, engine)
    // MySQL DDL ends the surrounding transaction. Keep each workspace lock through the official source inserts.
    if (engine === 'mysql') await tx.exec('START TRANSACTION')
    await ensureAllOfficialMarketSources(tx)
  }
  const transact = prepareSchema === prepare && engine === 'sqlite' && database.schemaTransaction
    ? database.schemaTransaction.bind(database) : database.transaction.bind(database)
  await transact(async tx => {
    if (engine === 'postgres') await tx.exec('SELECT pg_advisory_xact_lock(632819477)')
    // SQLite's BEGIN IMMEDIATE already serializes concurrent initializations.
    if (engine !== 'mysql') return prepareAndSeed(tx)

    // Use a session lock because implicit DDL commits release transaction locks.
    const key = "CONCAT('agent-schema:', MD5(DATABASE()))"
    const [lock] = await tx.rows<{ acquired: number }>(`SELECT GET_LOCK(${key}, 60) AS acquired`)
    if (Number(lock?.acquired) !== 1) throw new Error('Unable to lock database schema for initialization')
    try {
      await prepareAndSeed(tx)
      // Publish the marker and any missing system seeds before another initializer takes the lock.
      await tx.exec('COMMIT')
    } catch (failure) {
      await tx.exec('ROLLBACK')
      throw failure
    } finally {
      await tx.exec(`SELECT RELEASE_LOCK(${key})`)
    }
  })
}

export function initialize(database: Database, engine: Engine): Promise<void> {
  return initializeSchema(database, engine, prepare)
}

// Retain the historical upgrade suite without allowing those schemas to start the current server.
export function initializeLegacySchemaToV59(database: Database, engine: Engine): Promise<void> {
  return initializeSchema(database, engine, async tx => {
    await prepareLegacyInstalled(tx, engine, await tx.rows<Field>(inventoryQuery(engine)))
  })
}
