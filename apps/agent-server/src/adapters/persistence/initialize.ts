import { businessDashboardPinSchemaStatements, businessDashboardSchemaStatements, homeWorkItemSchemaStatements, managedPluginSchemaStatements,
  managedSkillSchemaStatements, schemaStatements, schemaTables, schemaVersion } from '../../../schema/index.mjs'
import type { Database, Engine, Transaction } from './database.js'

type Field = { table_name: string; column_name: string; is_primary: number; generated_bigint: number; is_required: number }

export class DisplayNameMigrationError extends Error {}

function incompatible(reason: string): never {
  throw new Error(`Incompatible database schema (${reason}). Configure an empty database for schema v${schemaVersion}. Existing data has not been migrated.`)
}

function inventoryQuery(engine: Engine): string {
  if (engine === 'sqlite') {
    // INTEGER PRIMARY KEY aliases the signed 64-bit rowid only when SQLite
    // has no separate PK index (excludes WITHOUT ROWID and inline DESC).
    return `SELECT t.name AS table_name, c.name AS column_name, c.pk AS is_primary, c."notnull" AS is_required,
        CASE WHEN c.pk = 1 AND c.type = 'INTEGER' AND NOT EXISTS (
          SELECT 1 FROM pragma_index_list(t.name) WHERE origin = 'pk'
        ) THEN 1 ELSE 0 END AS generated_bigint
      FROM main.sqlite_schema t LEFT JOIN pragma_table_xinfo(t.name) c ON TRUE
      WHERE t.type IN ('table', 'view') AND t.name NOT GLOB 'sqlite_*'`
  }
  if (engine === 'mysql') {
    return `SELECT table_name AS table_name, column_name AS column_name, (column_key = 'PRI') AS is_primary, (is_nullable = 'NO') AS is_required,
        (data_type = 'bigint' AND column_type NOT LIKE '%unsigned%' AND extra LIKE '%auto_increment%') AS generated_bigint
      FROM information_schema.columns WHERE table_schema = DATABASE()`
  }
  return `SELECT t.relname AS table_name, a.attname AS column_name, a.attnotnull::integer AS is_required,
      CASE WHEN a.attnum = ANY(pk.conkey) THEN 1 ELSE 0 END AS is_primary,
      CASE WHEN a.atttypid = 'pg_catalog.int8'::regtype AND a.attidentity IN ('a', 'd') THEN 1 ELSE 0 END AS generated_bigint
    FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
    LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_constraint pk ON pk.conrelid = t.oid AND pk.contype = 'p'
    WHERE n.nspname = current_schema() AND t.relkind IN ('r', 'p', 'v', 'm', 'f')`
}

function verifyInstalled(fields: Field[], tables = schemaTables): void {
  for (const table of tables) {
    const columns = fields.filter(field => field.table_name === table.name)
    const primary = columns.filter(field => Number(field.is_primary) > 0)
    if (primary.length !== 1 || primary[0]?.column_name !== 'id') incompatible(`expected ${table.name}.id primary key`)
    if (Number(primary[0].generated_bigint) !== 1) incompatible(`expected generated signed bigint ${table.name}.id`)
    const names = new Set(columns.map(field => field.column_name))
    for (const { name } of table.columns) {
      if (!names.has(name)) incompatible(`missing ${table.name}.${name}`)
    }
  }
  const project = fields.find(field => field.table_name === 'conversations' && field.column_name === 'project_id')
  if (Number(project?.is_required) !== 1) incompatible('expected required conversations.project_id')
}

async function installPackageTables(tx: Transaction, engine: Engine, fields: Field[],
  family: 'managed_skill' | 'managed_plugin' | 'home_work_item' | 'business_dashboard', statements: string[]) {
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

async function prepareInstalled(tx: Transaction, engine: Engine, fields: Field[]): Promise<void> {
  if (!fields.some(field => field.table_name === 'schema_migrations' && field.column_name === 'version')) {
    incompatible('missing schema_migrations.version')
  }
  const versions = await tx.rows<{ version: number }>('SELECT version FROM schema_migrations')
  const version = versions.length === 1 ? versions[0]?.version : undefined
  if (version === schemaVersion) return verifyInstalled(fields)
  if (version === 39) {
    verifyInstalled(fields, schemaTables.filter(table => table.name !== 'business_dashboard_pins'))
    await installPackageTables(tx, engine, fields, 'business_dashboard', businessDashboardPinSchemaStatements(engine))
    verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)))
    await advanceVersion(tx, 39, schemaVersion)
    return
  }
  if (version !== 34 && version !== 35 && version !== 36 && version !== 37 && version !== 38) incompatible('unexpected or missing version')

  const v38Tables = schemaTables.filter(table => !table.name.startsWith('business_dashboard_'))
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
  verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)))
  await advanceVersion(tx, 38, schemaVersion)
}

async function prepare(tx: Transaction, engine: Engine): Promise<void> {
  const fields = await tx.rows<Field>(inventoryQuery(engine))
  if (fields.length) {
    await prepareInstalled(tx, engine, fields)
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

export async function initialize(database: Database, engine: Engine): Promise<void> {
  await database.transaction(async tx => {
    if (engine === 'postgres') await tx.exec('SELECT pg_advisory_xact_lock(632819477)')
    // SQLite's BEGIN IMMEDIATE already serializes concurrent initializations.
    if (engine !== 'mysql') return prepare(tx, engine)

    // Use a session lock because implicit DDL commits release transaction locks.
    const key = "CONCAT('agent-schema:', MD5(DATABASE()))"
    const [lock] = await tx.rows<{ acquired: number }>(`SELECT GET_LOCK(${key}, 60) AS acquired`)
    if (Number(lock?.acquired) !== 1) throw new Error('Unable to lock database schema for initialization')
    try {
      await prepare(tx, engine)
    } finally {
      await tx.exec(`SELECT RELEASE_LOCK(${key})`)
    }
  })
}
