import { readFileSync } from 'node:fs'
import { mysqlStatements } from './mysql.mjs'
import { postgresStatements } from './postgres.mjs'
import { epochMilliseconds, sqliteStatements } from './sqlite.mjs'

export const schemaTables = ['core', 'catalog', 'market'].flatMap((name) =>
  JSON.parse(readFileSync(new URL(`./model/${name}.json`, import.meta.url), 'utf8')))

export const schemaVersion = 33
export const expertAccessVersion = 26
export const expertAvailabilityVersion = 27
export const expertMarketTaxonomyVersion = 29
export const marketCatalogVersion = 31
export const expertAccessTables = [
  'expert_shares', 'expert_market_listings', 'expert_market_installs', 'expert_availability_events',
]
export const expertMarketTaxonomyTables = ['expert_market_domains', 'expert_market_categories']
export const marketCatalogTables = ['market_sources', 'market_items']

const listingTable = 'expert_market_listings'
const listingCategoryForeignKey = 'expert_market_listings_category_fkey'
const auditNow = { postgres: 'CURRENT_TIMESTAMP(3)', mysql: 'UTC_TIMESTAMP(3)', sqlite: epochMilliseconds }

const initialMarketDomains = [
  ['quality-safety', '质量安全', 1],
  ['supply-manufacturing', '供应制造', 2],
  ['supply-logistics', '供应物流', 3],
  ['supply-chain', '供应链', 4],
]
const qualitySafetyCategories = [
  ['quality-safety-planning', '质量策划', 1],
  ['quality-safety-control', '质量控制', 2],
  ['quality-safety-improvement', '质量改进', 3],
  ['quality-safety-data-analysis', '质量数据分析', 4],
]

export function expertCatalogStatements(engine, version, existingTables, existingForeignKeys, hasListingCategory) {
  const tables = schemaTables.filter(({ name }) => expertMarketTaxonomyTables.includes(name) ||
    (version < expertAccessVersion && expertAccessTables.includes(name)))
  const missing = tables.filter(({ name }) => !existingTables.includes(name))
  const addListingCategory = existingTables.includes(listingTable) && !hasListingCategory
  const categoryLimit = schemaTables.find(({ name }) => name === listingTable).columns
    .find(({ name }) => name === 'category_id').limit
  if (engine !== 'mysql') {
    const statements = engine === 'sqlite' ? sqliteStatements(missing) : postgresStatements(missing)
    const length = engine === 'sqlite' ? 'length' : 'char_length'
    if (addListingCategory) statements.push(
      `ALTER TABLE ${listingTable} ADD COLUMN category_id TEXT CHECK (${length}(category_id) <= ${categoryLimit})`
      + ` CONSTRAINT ${listingCategoryForeignKey} REFERENCES expert_market_categories (category_id);`,
    )
    return statements
  }

  const statements = mysqlStatements(missing)
  if (addListingCategory) statements.push(
    `ALTER TABLE ${listingTable} ADD COLUMN category_id VARCHAR(${categoryLimit});`,
  )
  // A stopped MySQL upgrade may retain created tables or columns but lack a foreign key.
  for (const table of schemaTables.filter(({ name }) => existingTables.includes(name) &&
    (name === listingTable || tables.some(candidate => candidate.name === name)))) {
    const constraints = table.constraints.filter(key => key.kind === 'foreign' &&
      !existingForeignKeys.includes(key.name) &&
      (table.name !== listingTable || version < expertAccessVersion || key.name === listingCategoryForeignKey))
    if (constraints.length) statements.push(...mysqlStatements([{ ...table, constraints, indexes: [] }]).slice(1))
  }
  return statements
}

export function marketCatalogStatements(engine, existingTables, existingIndexes, existingForeignKeys) {
  const tables = schemaTables.filter(table => marketCatalogTables.includes(table.name))
  const missing = tables.filter(table => !existingTables.includes(table.name))
  if (engine === 'postgres') return postgresStatements(missing)
  if (engine === 'sqlite') return sqliteStatements(missing)

  // MySQL can retain a table while its indexes or references are still pending.
  const statements = mysqlStatements(missing)
  for (const table of tables.filter(table => existingTables.includes(table.name))) {
    const indexes = table.indexes.filter(index => !existingIndexes.includes(index.name))
    const constraints = table.constraints.filter(key => key.kind === 'foreign' && !existingForeignKeys.includes(key.name))
    statements.push(...mysqlStatements([{ ...table, indexes, constraints }]).slice(1))
  }
  return statements
}

function insertMissingSeed(engine, table, columns, values) {
  const literal = value => typeof value === 'string' ? `'${value.replaceAll("'", "''")}'` : String(value)
  const now = auditNow[engine]
  const source = engine === 'mysql' ? ' FROM DUAL' : ''
  return `INSERT INTO ${table} (${columns.join(', ')}, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT ${values.map(literal).join(', ')}, ${now}, ${now}, 'system', 'system'${source}
WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE ${columns[0]} = ${literal(values[0])});`
}

export function expertMarketTaxonomySeedStatements(engine) {
  return [
    ...initialMarketDomains.map(domain => insertMissingSeed(engine, 'expert_market_domains',
      ['domain_id', 'name', 'sort_order'], domain)),
    ...qualitySafetyCategorySeedStatements(engine),
    ...initialMarketDomains.filter(([domainId]) => domainId !== 'quality-safety')
      .map(([domainId]) => insertMissingSeed(engine, 'expert_market_categories',
        ['category_id', 'domain_id', 'name', 'sort_order'], [`${domainId}-general`, domainId, '通用', 1])),
  ]
}

export function qualitySafetyCategorySeedStatements(engine) {
  return qualitySafetyCategories.map(([categoryId, name, order]) => insertMissingSeed(engine, 'expert_market_categories',
    ['category_id', 'domain_id', 'name', 'sort_order'], [categoryId, 'quality-safety', name, order]))
}

// Bootstrap runs before the application's audited transaction wrapper exists.
function marker(now) {
  return `INSERT INTO schema_migrations (version, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES (${schemaVersion}, ${now}, ${now}, 'system', 'system');`
}

export function schemaStatements(engine) {
  let statements
  switch (engine) {
    case 'postgres': statements = postgresStatements(schemaTables); break
    case 'mysql': statements = mysqlStatements(schemaTables); break
    case 'sqlite': statements = sqliteStatements(schemaTables); break
    default: throw new Error('数据库类型必须是 postgres、mysql 或 sqlite')
  }
  return [...statements, ...expertMarketTaxonomySeedStatements(engine), marker(auditNow[engine])]
}

export function renderDatabaseSchema(engine) {
  const statements = schemaStatements(engine)
  const transaction = engine === 'mysql' ? statements : ['BEGIN;', ...statements, 'COMMIT;']
  return (engine === 'sqlite' ? ['PRAGMA foreign_keys = ON;', ...transaction] : transaction).join('\n\n') + '\n'
}
