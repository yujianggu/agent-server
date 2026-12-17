import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { mysqlStagedColumns, schemaStatements, schemaTables, schemaVersion } from '../../../schema/index.mjs'
import { prepareAudit } from './audit-transaction.js'
import type { Database, DatabaseOptions, Engine, Transaction } from './database.js'

type Field = {
  table_name: string
  column_name: string
  is_primary: number
  generated_bigint: number
  signed_bigint: number
  is_required: number
}

export class IncompatibleDatabaseSchemaError extends Error {}

function incompatible(reason: string): never {
  throw new IncompatibleDatabaseSchemaError(
    `Incompatible database schema (${reason}). Configure a new empty database for schema v${schemaVersion}. Existing data has not been changed.`)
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

function verifyInstalled(fields: Field[], engine: Engine): void {
  const tables = new Map<string, Map<string, Field>>()
  for (const field of fields) {
    const columns = tables.get(field.table_name) ?? new Map<string, Field>()
    columns.set(field.column_name, field)
    tables.set(field.table_name, columns)
  }
  for (const table of schemaTables) {
    const columns = tables.get(table.name)
    const primary = columns && [...columns.values()].filter(field => Number(field.is_primary) > 0)
    if (primary?.length !== 1 || primary[0]?.column_name !== 'id') incompatible(`expected ${table.name}.id primary key`)
    if (Number(primary[0].generated_bigint) !== 1) incompatible(`expected generated signed bigint ${table.name}.id`)

    const staged = engine === 'mysql' ? mysqlStagedColumns(table) : undefined
    for (const { name, type, nullable } of table.columns) {
      const column = columns?.get(name)
      if (!column) incompatible(`missing ${table.name}.${name}`)
      if (type === 'bigint' && Number(column.signed_bigint) !== 1) incompatible(`expected signed bigint ${table.name}.${name}`)
      if (name !== 'id' && !nullable && !staged?.has(name) && Number(column.is_required) !== 1) {
        incompatible(`expected required ${table.name}.${name}`)
      }
    }
  }
}

async function prepare(tx: Transaction, engine: Engine, localDirectorySeed?: DatabaseOptions['localDirectorySeed']): Promise<void> {
  const fields = await tx.rows<Field>(inventoryQuery(engine))
  if (fields.length) {
    if (!fields.some(field => field.table_name === 'schema_migrations' && field.column_name === 'version')) {
      incompatible('missing schema_migrations.version')
    }
    const versions = await tx.rows<{ version: number }>('SELECT version FROM schema_migrations')
    if (versions.length !== 1) incompatible('expected one schema version record')
    if (versions[0]?.version !== schemaVersion) {
      incompatible(`found schema v${versions[0]?.version}; expected v${schemaVersion}`)
    }
    verifyInstalled(fields, engine)
    return
  }

  const statements = schemaStatements(engine)
  if (engine === 'mysql') {
    // MySQL DDL commits implicitly. Write the version only after every DDL statement succeeds.
    for (const statement of statements) await tx.exec(statement)
  } else {
    await tx.exec(statements.join('\n'))
  }
  if (localDirectorySeed) {
    const seed = await readFile(new URL('../../../schema/init-local-work-directories.sql', import.meta.url), 'utf8')
    const { sql, values } = prepareAudit(engine, 'system', seed, [localDirectorySeed.projectRootOverride ?? null, homedir()])
    await tx.run(sql, values)
  }
}

export async function initialize(database: Database, engine: Engine, localDirectorySeed?: DatabaseOptions['localDirectorySeed']): Promise<void> {
  await database.transaction(async tx => {
    if (engine === 'postgres') await tx.exec('SELECT pg_advisory_xact_lock(632819477)')
    // SQLite's BEGIN IMMEDIATE already serializes concurrent initializations.
    if (engine !== 'mysql') {
      await prepare(tx, engine, localDirectorySeed)
      if (engine === 'sqlite' && (await tx.rows('PRAGMA foreign_key_check')).length) incompatible('SQLite foreign key check failed')
      return
    }

    // Use a session lock because implicit DDL commits release transaction locks.
    const key = "CONCAT('agent-schema:', MD5(DATABASE()))"
    const [lock] = await tx.rows<{ acquired: number }>(`SELECT GET_LOCK(${key}, 60) AS acquired`)
    if (Number(lock?.acquired) !== 1) throw new Error('Unable to lock database schema for initialization')
    try {
      await prepare(tx, engine)
      // Publish the schema marker before another initializer takes the lock.
      await tx.exec('COMMIT')
    } catch (failure) {
      await tx.exec('ROLLBACK')
      throw failure
    } finally {
      await tx.exec(`SELECT RELEASE_LOCK(${key})`)
    }
  })
}
