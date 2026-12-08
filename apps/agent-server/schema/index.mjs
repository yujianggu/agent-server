import { readFileSync } from 'node:fs'
import { mysqlStatements } from './mysql.mjs'
import { postgresStatements } from './postgres.mjs'
import { epochMilliseconds, sqliteStatements } from './sqlite.mjs'

function model(name) {
  return JSON.parse(readFileSync(new URL(`./model/${name}.json`, import.meta.url), 'utf8'))
}

const managedSkillTables = model('managed-skills')
const managedPluginTables = model('managed-plugins')
const homeWorkItemTables = model('home-work-items')
const businessDashboardTables = model('business-dashboards')
export const schemaTables = [...['core', 'catalog', 'market'].flatMap(model), ...managedSkillTables, ...managedPluginTables,
  ...homeWorkItemTables, ...businessDashboardTables]

export const schemaVersion = 40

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

function insertMissingSeed(engine, table, columns, values) {
  const literal = value => typeof value === 'string' ? `'${value.replaceAll("'", "''")}'` : String(value)
  const now = auditNow[engine]
  const source = engine === 'mysql' ? ' FROM DUAL' : ''
  return `INSERT INTO ${table} (${columns.join(', ')}, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT ${values.map(literal).join(', ')}, ${now}, ${now}, 'system', 'system'${source}
WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE ${columns[0]} = ${literal(values[0])});`
}

function expertMarketTaxonomySeedStatements(engine) {
  return [
    ...initialMarketDomains.map(domain => insertMissingSeed(engine, 'expert_market_domains',
      ['domain_id', 'name', 'sort_order'], domain)),
    ...qualitySafetyCategorySeedStatements(engine),
    ...initialMarketDomains.filter(([domainId]) => domainId !== 'quality-safety')
      .map(([domainId]) => insertMissingSeed(engine, 'expert_market_categories',
        ['category_id', 'domain_id', 'name', 'sort_order'], [`${domainId}-general`, domainId, '通用', 1])),
  ]
}

function qualitySafetyCategorySeedStatements(engine) {
  return qualitySafetyCategories.map(([categoryId, name, order]) => insertMissingSeed(engine, 'expert_market_categories',
    ['category_id', 'domain_id', 'name', 'sort_order'], [categoryId, 'quality-safety', name, order]))
}

// Bootstrap runs before the application's audited transaction wrapper exists.
function marker(now) {
  return `INSERT INTO schema_migrations (version, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES (${schemaVersion}, ${now}, ${now}, 'system', 'system');`
}

function statementsFor(engine, tables) {
  switch (engine) {
    case 'postgres': return postgresStatements(tables)
    case 'mysql': return mysqlStatements(tables)
    case 'sqlite': return sqliteStatements(tables)
    default: throw new Error('数据库类型必须是 postgres、mysql 或 sqlite')
  }
}

export function managedSkillSchemaStatements(engine) {
  return statementsFor(engine, managedSkillTables)
}

export function managedPluginSchemaStatements(engine) {
  return statementsFor(engine, managedPluginTables)
}

export function homeWorkItemSchemaStatements(engine) {
  return statementsFor(engine, homeWorkItemTables)
}

export function businessDashboardSchemaStatements(engine) {
  return statementsFor(engine, businessDashboardTables)
}

export function businessDashboardPinSchemaStatements(engine) {
  return statementsFor(engine, businessDashboardTables.filter(table => table.name === 'business_dashboard_pins'))
}

export function schemaStatements(engine) {
  return [...statementsFor(engine, schemaTables), ...expertMarketTaxonomySeedStatements(engine), marker(auditNow[engine])]
}

export function renderDatabaseSchema(engine) {
  const statements = schemaStatements(engine)
  const transaction = engine === 'mysql' ? statements : ['BEGIN;', ...statements, 'COMMIT;']
  return (engine === 'sqlite' ? ['PRAGMA foreign_keys = ON;', ...transaction] : transaction).join('\n\n') + '\n'
}
