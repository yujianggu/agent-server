import { managedSkillSchemaStatements, schemaStatements, schemaTables, schemaVersion } from '../../../schema/index.mjs'
import type { Database, Engine, Transaction } from './database.js'

type Field = { table_name: string; column_name: string; is_primary: number; generated_bigint: number; is_required: number }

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

async function migrateManagedSkills(tx: Transaction, engine: Engine, fields: Field[]) {
  verifyInstalled(fields, schemaTables.filter(table => !table.name.startsWith('managed_skill')))
  const statements = managedSkillSchemaStatements(engine)
  if (engine === 'mysql') {
    // MySQL commits DDL implicitly. A restart can complete a partially applied migration.
    const tables = new Set(fields.map(field => field.table_name))
    const indexes = await tx.rows<{ index_name: string }>(`SELECT DISTINCT index_name AS index_name FROM information_schema.statistics
      WHERE table_schema = DATABASE() AND table_name LIKE 'managed_skill%'`)
    const constraints = await tx.rows<{ constraint_name: string }>(`SELECT constraint_name AS constraint_name FROM information_schema.table_constraints
      WHERE constraint_schema = DATABASE() AND table_name LIKE 'managed_skill%'`)
    const existing = new Set([...indexes.map(row => row.index_name), ...constraints.map(row => row.constraint_name), ...tables])
    for (const statement of statements) {
      const object = /(?:^CREATE TABLE|^CREATE INDEX|ADD CONSTRAINT) `([^\x60]+)`/.exec(statement)?.[1]
      if (!object || !existing.has(object)) await tx.exec(statement)
    }
  } else {
    await tx.exec(statements.join('\n'))
  }
  verifyInstalled(await tx.rows<Field>(inventoryQuery(engine)))
  await tx.run(`UPDATE schema_migrations SET version = $1, updated_at = $2::timestamptz, updated_by_user_id = 'system'
    WHERE version = 34`, [schemaVersion, new Date()])
}

async function prepareInstalled(tx: Transaction, engine: Engine, fields: Field[]): Promise<void> {
  if (!fields.some(field => field.table_name === 'schema_migrations' && field.column_name === 'version')) {
    incompatible('missing schema_migrations.version')
  }
  const versions = await tx.rows<{ version: number }>('SELECT version FROM schema_migrations')
  if (versions.length === 1 && versions[0]?.version === 34) return migrateManagedSkills(tx, engine, fields)
  if (versions.length !== 1 || versions[0]?.version !== schemaVersion) incompatible('unexpected or missing version')
  verifyInstalled(fields)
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
