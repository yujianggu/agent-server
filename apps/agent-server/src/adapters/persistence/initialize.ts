import { defaultExpertIcon } from '@agent-server/protocol'
import { expertAccessTables, expertAccessVersion, expertAvailabilityVersion, expertCatalogStatements,
  expertMarketTaxonomySeedStatements, expertMarketTaxonomyTables, expertMarketTaxonomyVersion, marketCatalogStatements,
  marketCatalogTables, marketCatalogVersion, qualitySafetyCategorySeedStatements,
  schemaStatements, schemaTables, schemaVersion } from '../../../schema/index.mjs'
import type { Database, Engine, Transaction } from './database.js'
import { defaultExpertCategories } from './expert-categories.js'
import { classifyMarketSources } from './market-source-migration.js'

type Field = { table_name: string; column_name: string; is_primary: number; generated_bigint: number }

const categoryMetadataVersion = 24
const workspaceAccessRetiredVersion = 28
const qualitySafetyCategoriesVersion = 30
const marketSourceKindVersion = 32
const projectDirectoryVersion = 33
const addedColumns = [
  { version: projectDirectoryVersion, table: 'conversations', name: 'removed_project_id', limit: 128 },
  { version: projectDirectoryVersion, table: 'conversations', name: 'project_scope_unverified', boolean: true },
  { version: categoryMetadataVersion, table: 'expert_folders', name: 'icon', limit: 32, fallback: "'folder'" },
  { version: categoryMetadataVersion, table: 'expert_folders', name: 'description', limit: 1000, fallback: "''" },
  { version: 25, table: 'expert_revisions', name: 'icon', limit: 32, fallback: `'${defaultExpertIcon}'` },
  { version: expertAccessVersion, table: 'turns', name: 'expert_access_source', limit: 16 },
  { version: expertAvailabilityVersion, table: 'turns', name: 'expert_availability_generation', integer: true },
  { version: expertAvailabilityVersion, table: 'experts', name: 'availability_generation', integer: true },
] as const
type AddedColumn = typeof addedColumns[number]

function incompatible(reason: string): never {
  throw new Error(`Incompatible database schema (${reason}). Configure an empty database for schema v${schemaVersion}. Existing data has not been migrated.`)
}

function inventoryQuery(engine: Engine): string {
  if (engine === 'sqlite') {
    // INTEGER PRIMARY KEY aliases the signed 64-bit rowid only when SQLite
    // has no separate PK index (excludes WITHOUT ROWID and inline DESC).
    return `SELECT t.name AS table_name, c.name AS column_name, c.pk AS is_primary,
        CASE WHEN c.pk = 1 AND c.type = 'INTEGER' AND NOT EXISTS (
          SELECT 1 FROM pragma_index_list(t.name) WHERE origin = 'pk'
        ) THEN 1 ELSE 0 END AS generated_bigint
      FROM main.sqlite_schema t LEFT JOIN pragma_table_xinfo(t.name) c ON TRUE
      WHERE t.type IN ('table', 'view') AND t.name NOT GLOB 'sqlite_*'`
  }
  if (engine === 'mysql') {
    return `SELECT table_name AS table_name, column_name AS column_name, (column_key = 'PRI') AS is_primary,
        (data_type = 'bigint' AND column_type NOT LIKE '%unsigned%' AND extra LIKE '%auto_increment%') AS generated_bigint
      FROM information_schema.columns WHERE table_schema = DATABASE()`
  }
  return `SELECT t.relname AS table_name, a.attname AS column_name,
      CASE WHEN a.attnum = ANY(pk.conkey) THEN 1 ELSE 0 END AS is_primary,
      CASE WHEN a.atttypid = 'pg_catalog.int8'::regtype AND a.attidentity IN ('a', 'd') THEN 1 ELSE 0 END AS generated_bigint
    FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
    LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_constraint pk ON pk.conrelid = t.oid AND pk.contype = 'p'
    WHERE n.nspname = current_schema() AND t.relkind IN ('r', 'p', 'v', 'm', 'f')`
}

function verifyInstalled(fields: Field[], pending: AddedColumn[], version: number): void {
  for (const table of schemaTables) {
    const columns = fields.filter(field => field.table_name === table.name)
    if (!columns.length && version < expertAccessVersion && expertAccessTables.includes(table.name)) continue
    if (!columns.length && version < expertMarketTaxonomyVersion && expertMarketTaxonomyTables.includes(table.name)) continue
    if (!columns.length && version < marketCatalogVersion && marketCatalogTables.includes(table.name)) continue
    const primary = columns.filter(field => Number(field.is_primary) > 0)
    if (primary.length !== 1 || primary[0]?.column_name !== 'id') incompatible(`expected ${table.name}.id primary key`)
    if (Number(primary[0].generated_bigint) !== 1) incompatible(`expected generated signed bigint ${table.name}.id`)
    const names = new Set(columns.map(field => field.column_name))
    for (const { name } of table.columns) {
      if (pending.some(column => column.table === table.name && column.name === name)) continue
      if (version < expertMarketTaxonomyVersion && table.name === 'expert_market_listings' && name === 'category_id') continue
      if (version < marketSourceKindVersion && table.name === 'market_sources' && name === 'kind') continue
      if (!names.has(name)) incompatible(`missing ${table.name}.${name}`)
    }
  }
}

function addedColumnDefinition(engine: Engine, column: AddedColumn): string {
  if ('integer' in column) return 'INTEGER NOT NULL DEFAULT 0'
  if ('boolean' in column) {
    if (engine === 'postgres') return 'BOOLEAN NOT NULL DEFAULT FALSE'
    const type = engine === 'sqlite' ? 'INTEGER' : 'BOOLEAN'
    return `${type} NOT NULL DEFAULT 0 CHECK (${column.name} IN (0, 1))`
  }
  const type = engine === 'mysql' ? `VARCHAR(${column.limit})` : 'TEXT'
  const fallback = 'fallback' in column ? ` NOT NULL DEFAULT ${column.fallback}` : ''
  const length = engine === 'sqlite' ? 'length' : 'char_length'
  const check = engine === 'mysql' ? '' : ` CHECK (${length}(${column.name}) <= ${column.limit})`
  return type + fallback + check
}

async function upgradeExpertCatalog(tx: Transaction, engine: Engine, fields: Field[], version: number): Promise<void> {
  const existingTables = [...expertMarketTaxonomyTables, ...expertAccessTables]
    .filter(table => fields.some(field => field.table_name === table))
  const hasListingCategory = fields.some(field =>
    field.table_name === 'expert_market_listings' && field.column_name === 'category_id')
  // On MySQL, a stopped migration can have created a table before adding its foreign keys.
  const existingReferences = engine === 'mysql' && existingTables.length
    ? await tx.rows<{ name: string }>(`
      SELECT constraint_name AS name FROM information_schema.referential_constraints
      WHERE constraint_schema = DATABASE()
    `)
    : []
  for (const statement of expertCatalogStatements(engine, version, existingTables,
    existingReferences.map(({ name }) => name), hasListingCategory)) {
    await tx.exec(statement)
  }
}

async function upgradeMarketCatalog(tx: Transaction, engine: Engine, fields: Field[]): Promise<void> {
  const existingTables = marketCatalogTables.filter(table => fields.some(field => field.table_name === table))
  const resumeMysql = engine === 'mysql' && existingTables.length > 0
  const indexes = resumeMysql ? await tx.rows<{ name: string }>(`
    SELECT DISTINCT index_name AS name FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name IN ('market_sources', 'market_items')
  `) : []
  const references = resumeMysql ? await tx.rows<{ name: string }>(`
    SELECT constraint_name AS name FROM information_schema.referential_constraints
    WHERE constraint_schema = DATABASE() AND table_name IN ('market_sources', 'market_items')
  `) : []
  for (const statement of marketCatalogStatements(engine, existingTables, indexes.map(({ name }) => name),
    references.map(({ name }) => name))) await tx.exec(statement)
}

async function upgradeInstalled(tx: Transaction, engine: Engine, fields: Field[], version: number, pending: AddedColumn[]): Promise<void> {
  for (const column of pending) {
    const { table, name } = column
    // MySQL can retain a successfully added column after an interrupted upgrade.
    if (fields.some(field => field.table_name === table && field.column_name === name)) continue
    await tx.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${addedColumnDefinition(engine, column)}`)
  }
  if (version < expertMarketTaxonomyVersion) await upgradeExpertCatalog(tx, engine, fields, version)
  if (version < marketCatalogVersion) await upgradeMarketCatalog(tx, engine, fields)
  const sourceFields = fields.filter(field => field.table_name === 'market_sources')
  if (version < marketSourceKindVersion && sourceFields.length && !sourceFields.some(field => field.column_name === 'kind')) {
    const type = engine === 'mysql' ? 'VARCHAR(16)' : 'TEXT'
    await tx.exec(`ALTER TABLE market_sources ADD COLUMN kind ${type} NOT NULL DEFAULT 'plugin'
      CONSTRAINT market_sources_kind_check CHECK (kind IN ('plugin', 'skill'))`)
  }

  // MySQL DDL commits implicitly. Commit the data changes while the session lock is still held.
  if (engine === 'mysql') await tx.exec('START TRANSACTION')
  try {
    if (version < categoryMetadataVersion) {
      for (const { kind, icon, description } of defaultExpertCategories) {
        await tx.run('UPDATE expert_folders SET icon = $1, description = $2 WHERE default_kind = $3', [icon, description, kind])
      }
    }
    if (version < workspaceAccessRetiredVersion &&
        fields.some(field => field.table_name === 'experts' && field.column_name === 'workspace_visible')) {
      await tx.run('UPDATE experts SET workspace_visible = FALSE WHERE workspace_visible = TRUE')
    }
    if (version < qualitySafetyCategoriesVersion) {
      const seeds = version < expertMarketTaxonomyVersion
        ? expertMarketTaxonomySeedStatements(engine)
        : qualitySafetyCategorySeedStatements(engine)
      for (const statement of seeds) await tx.exec(statement)
      await tx.run(`
        UPDATE expert_market_categories SET enabled = FALSE, updated_at = clock_timestamp(), updated_by_user_id = 'system'
        WHERE category_id = $1 AND domain_id = $2 AND enabled
      `, ['quality-safety-general', 'quality-safety'])
    }
    // Prior versions cleared the project ID on removal. A chat created during that membership may
    // be a detached project chat. Scheduled-task chats have always been created as personal chats.
    if (version < projectDirectoryVersion) await tx.run(`
      UPDATE conversations SET project_scope_unverified = TRUE WHERE project_id IS NULL AND removed_project_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM scheduled_tasks t WHERE t.conversation_id = conversations.conversation_id)
        AND EXISTS (
          SELECT 1 FROM project_memberships m JOIN projects p
            ON (m.workspace_id, m.project_id) = (p.workspace_id, p.project_id)
          WHERE m.workspace_id = conversations.workspace_id AND m.user_id = conversations.owner_id
            AND p.removed_at IS NOT NULL AND (conversations.created_at IS NULL OR (
              conversations.created_at <= p.removed_at
              AND (p.created_at IS NULL OR conversations.created_at >= p.created_at)
              AND (m.created_at IS NULL OR conversations.created_at >= m.created_at)
            ))
        )
    `)
    if (version < marketSourceKindVersion && sourceFields.length) await classifyMarketSources(tx)
    await tx.run('UPDATE schema_migrations SET version = $1 WHERE version = $2', [schemaVersion, version])
    if (engine === 'mysql') await tx.exec('COMMIT')
  } catch (error) {
    if (engine === 'mysql') await tx.exec('ROLLBACK')
    throw error
  }
}

async function prepareInstalled(tx: Transaction, engine: Engine, fields: Field[]): Promise<void> {
  if (!fields.some(field => field.table_name === 'schema_migrations' && field.column_name === 'version')) {
    incompatible('missing schema_migrations.version')
  }
  const versions = await tx.rows<{ version: number }>('SELECT version FROM schema_migrations')
  const version = versions.length === 1 ? versions[0]?.version : undefined
  if (version === undefined || version < 23 || version > schemaVersion) incompatible('unexpected or missing version')
  const pending = addedColumns.filter(column => column.version > version)
  verifyInstalled(fields, pending, version)
  if (version !== schemaVersion) await upgradeInstalled(tx, engine, fields, version, pending)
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
