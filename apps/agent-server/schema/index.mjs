import { readFileSync } from 'node:fs'
import { mysqlStatements, renderMysqlScript } from './mysql.mjs'
import { postgresStatements } from './postgres.mjs'
import { epochMilliseconds, sqliteStatements } from './sqlite.mjs'

export { mysqlStagedColumns } from './mysql.mjs'

function model(name) {
  return JSON.parse(readFileSync(new URL(`./model/${name}.json`, import.meta.url), 'utf8'))
}

export const schemaTables = [
  'core', 'catalog', 'market', 'market-source-sync', 'skill-market-categories', 'managed-skills',
  'managed-plugins', 'home-work-items', 'business-dashboards', 'data-dictionaries',
  'skill-install-git-operations', 'plugin-install-git-operations', 'server-work-directories', 'auth-identity-providers',
].flatMap(model)
export const schemaVersion = 77

export const systemSkills = [
  { id: 'skill-creator', name: 'Skill Creator', summary: 'Create or update reusable Codex skills' },
  { id: 'skill-installer', name: 'Skill Installer', summary: 'Install Codex skills from a catalog or a repository' },
]

const auditNow = { postgres: "(CURRENT_TIMESTAMP(3) AT TIME ZONE 'UTC')", mysql: 'UTC_TIMESTAMP(3)', sqlite: epochMilliseconds }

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

function skillMarketCategorySeedStatements(engine) {
  const categories = [
    ['development', '开发'], ['testing', '测试'], ['operations', '运维'], ['data-analysis', '数据分析'],
    ['office', '办公'], ['collaboration', '协作'], ['review', '审核'], ['other', '其他'],
  ]
  return categories.map(([id, name], index) => insertMissingSeed(engine, 'skill_market_categories',
    ['category_id', 'name', 'name_key', 'sort_order', 'enabled'], [id, name, name, (index + 1) * 10, true]))
}

// Bootstrap runs before the application's audited transaction wrapper exists.
function marker(version, now) {
  return `INSERT INTO schema_migrations (version, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES (${version}, ${now}, ${now}, 'system', 'system');`
}

function statementsFor(engine, tables) {
  switch (engine) {
    case 'postgres': return postgresStatements(tables)
    case 'mysql': return mysqlStatements(tables)
    case 'sqlite': return sqliteStatements(tables)
    default: throw new Error('数据库类型必须是 postgres、mysql 或 sqlite')
  }
}

export function systemSkillSeedStatements(engine) {
  const now = auditNow[engine]
  const from = engine === 'mysql' ? ' FROM DUAL' : ''
  return systemSkills.map(({ id }) => `INSERT INTO managed_skill_installations
  (skill_code, scope_type, source, installed_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT '${id}', 'system', 'system', ${now}, ${now}, ${now}, 'system', 'system'${from}
WHERE NOT EXISTS (SELECT 1 FROM managed_skill_installations WHERE scope_type = 'system' AND skill_code = '${id}');`)
}

function dictionaryValueSeed(engine, type, code, name, order) {
  const now = auditNow[engine]
  return `INSERT INTO data_dictionary_values (type_id, code, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT t.id, '${code}', '${name}', ${order}, ${now}, ${now}, 'system', 'system' FROM data_dictionary_types t
WHERE t.code = '${type}' AND NOT EXISTS (SELECT 1 FROM data_dictionary_values v WHERE v.type_id = t.id AND v.code = '${code}');`
}

function projectRootDirectorySeedStatement(engine) {
  return dictionaryValueSeed(engine, 'sys_server_dir_type', 'project-root-dir', '项目根目录', 30)
}

function workDirectorySeedStatements(engine) {
  return [
    insertMissingSeed(engine, 'data_dictionary_types', ['code', 'name', 'structure'],
      ['sys_server_dir_type', '系统配置-目录类型', 'flat']),
    ...[['skill_repo_dir', 'skill仓库目录', 10], ['plugin_repo_dir', 'plugin仓库目录', 20]].map(([code, name, order]) =>
      dictionaryValueSeed(engine, 'sys_server_dir_type', code, name, order)),
  ]
}

function marketKindSeedStatements(engine) {
  return [
    insertMissingSeed(engine, 'data_dictionary_types', ['code', 'name', 'structure'], ['market_kinds', '所属市场', 'flat']),
    dictionaryValueSeed(engine, 'market_kinds', 'skill', 'skill市场', 10),
    dictionaryValueSeed(engine, 'market_kinds', 'plugin', 'plugin市场', 20),
  ]
}

export function schemaStatements(engine) {
  return [...statementsFor(engine, schemaTables), ...expertMarketTaxonomySeedStatements(engine),
    ...systemSkillSeedStatements(engine), ...skillMarketCategorySeedStatements(engine),
    ...marketKindSeedStatements(engine), ...workDirectorySeedStatements(engine), projectRootDirectorySeedStatement(engine), marker(schemaVersion, auditNow[engine])]
}

export function renderDatabaseSchema(engine) {
  const statements = schemaStatements(engine)
  if (engine === 'mysql') return renderMysqlScript(statements)
  const transaction = ['BEGIN;', ...statements, 'COMMIT;']
  return (engine === 'sqlite' ? ['PRAGMA foreign_keys = ON;', ...transaction] : transaction).join('\n\n') + '\n'
}
