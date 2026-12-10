import { readFileSync } from 'node:fs'
import { mysqlStatements, renderMysqlScript } from './mysql.mjs'
import { postgresStatements } from './postgres.mjs'
import { epochMilliseconds, sqliteStatements } from './sqlite.mjs'

function model(name) {
  return JSON.parse(readFileSync(new URL(`./model/${name}.json`, import.meta.url), 'utf8'))
}

const v59ProjectTables = new Map(model('v59-project-tables').map(table => [table.name, table]))
const v60ProjectTables = new Map(model('v60-project-tables').map(table => [table.name, table]))
const v61ConversationTables = new Map(model('v61-conversation-tables').map(table => [table.name, table]))
const v65IdentityTables = new Map(model('v65-record-identities').map(table => [table.name, table]))
const v65Table = table => v65IdentityTables.get(table.name) ?? table
const canonicalManagedSkillTables = model('managed-skills')
const currentManagedSkillTables = canonicalManagedSkillTables.map(v65Table)
const managedSkillTables = currentManagedSkillTables.map(table => v59ProjectTables.get(table.name) ?? table)
const skillInstallGitOperationsV64 = model('v64-skill-install-git-operations')
const skillInstallGitOperations = model('skill-install-git-operations')
const managedSkillTablesV50 = [...managedSkillTables, ...model('v50-skill-listing-states')]
export const skillTableRenamesV50 = [
  ['managed_skill_versions', 'managed_skill_installable_versions'],
  ['managed_skill_releases', 'managed_skill_market_publications'],
  ['managed_skill_listings', 'managed_skill_market_listing_states'],
]
const namesV49 = new Map(skillTableRenamesV50.map(([previous, current]) => [current, previous]))
// Earlier migrations use the original table and FK target names, including on clean v34 upgrades.
const managedSkillTablesV49 = managedSkillTablesV50.map(table => ({
  ...table,
  name: namesV49.get(table.name) ?? table.name,
  constraints: table.constraints.map(key => namesV49.has(key.references?.table)
    ? { ...key, references: { ...key.references, table: namesV49.get(key.references.table) } } : key),
}))
const managedSkillTablesV48 = managedSkillTablesV49.map(table => table.name === 'managed_skill_spaces'
  ? { ...table, columns: [...table.columns.slice(0, 3), { name: 'draft_branch', type: 'text', nullable: false, limit: 24 }, ...table.columns.slice(3)] }
  : table)
const managedSkillTablesV46 = managedSkillTablesV48.map(table => table.name === 'managed_skill_versions'
  ? { ...table, columns: table.columns.filter(column => column.name !== 'first_installed_at') } : table)
const canonicalRepositorySnapshots = model('repository-skill-snapshots')
const repositorySnapshots = canonicalRepositorySnapshots.map(v65Table)
const [v45SkillInstallations] = model('v45-skill-installations')
const categoryTables = model('skill-market-categories')
const [v43SkillReleases] = model('v43-skill-releases')
const skillReleases = managedSkillTablesV49.find(table => table.name === v43SkillReleases.name)
const [v41UserInstallations, v41ProjectInstallations] = model('v41-skill-installations')
const [v42SkillInstallations] = model('v42-skill-installations')
const skillInstallations = managedSkillTablesV49.find(table => table.name === v41UserInstallations.name)
const managedSkillTablesV45 = managedSkillTablesV46.map(table => table === skillInstallations ? v45SkillInstallations : table)
const managedSkillTablesV43 = managedSkillTablesV45.map(table => table === skillReleases ? v43SkillReleases : table)
const managedSkillTablesV41 = managedSkillTablesV43.map(table => table === v45SkillInstallations ? v41UserInstallations : table)
const managedPluginTables = model('managed-plugins')
const dataDictionaryTables = model('data-dictionaries')
const canonicalHomeWorkItemTables = model('home-work-items')
const homeWorkItemTables = [v65IdentityTables.get('home_work_items')]
const businessDashboardTablesV64 = model('v64-business-dashboards')
const businessDashboardTables = model('business-dashboards')
const canonicalBaseTables = ['core', 'catalog', 'market'].flatMap(model)
const recordAliases = new Map([
  ['home_work_items', 'home_work_item_legacy_ids'],
  ['expert_folders', 'expert_folder_legacy_ids'],
  ['market_items', 'market_item_legacy_ids'],
])
const currentBaseTables = canonicalBaseTables.filter(table => ![...recordAliases.values()].includes(table.name)).map(v65Table)
const v63LibraryTables = new Map(model('v63-library-tables').map(table => [table.name, table]))
const v64ScheduledTaskTables = new Map(model('v64-scheduled-tasks').map(table => [table.name, table]))
const libraryLegacyIds = currentBaseTables.find(table => table.name === 'library_legacy_ids')
const scheduledTaskLegacyIds = currentBaseTables.find(table => table.name === 'scheduled_task_legacy_ids')
const preLibraryBaseTables = currentBaseTables.filter(table => table !== libraryLegacyIds && table !== scheduledTaskLegacyIds)
  .map(table => v63LibraryTables.get(table.name) ?? v64ScheduledTaskTables.get(table.name) ?? table)
const currentLibraryTables = new Map(currentBaseTables
  .filter(table => v63LibraryTables.has(table.name)).map(table => [table.name, table]))
const workspaceRecordTables = [...businessDashboardTables, ...skillInstallGitOperations, ...currentBaseTables
  .filter(table => v64ScheduledTaskTables.has(table.name) || table === scheduledTaskLegacyIds)]
const workspaceRecordsByName = new Map(workspaceRecordTables.map(table => [table.name, table]))
const workspaceRecordAdditions = new Map([
  ['business_dashboard_pins', workspaceRecordsByName.get('business_dashboard_legacy_ids')],
  ['scheduled_tasks', scheduledTaskLegacyIds],
])
const legacyConversationIds = currentBaseTables.find(table => table.name === 'conversation_legacy_ids')
const currentConversationTables = new Map(preLibraryBaseTables
  .filter(table => v61ConversationTables.has(table.name)).map(table => [table.name, table]))
const v62ExpertTables = new Map(model('v62-expert-tables').map(table => [table.name, table]))
const currentExpertTables = new Map(preLibraryBaseTables
  .filter(table => v62ExpertTables.has(table.name)).map(table => [table.name, table]))
const users = currentBaseTables.find(table => table.name === 'users')
const [v57Users] = model('v57-users')
const externalIdentities = currentBaseTables.find(table => table.name === 'external_identities')
const historicalBaseTables = preLibraryBaseTables.filter(table => table !== legacyConversationIds)
  .flatMap(table => table.name === 'project_pins'
    ? [v59ProjectTables.get('project_memberships'), table]
    : [v61ConversationTables.get(table.name) ?? v62ExpertTables.get(table.name) ?? table])
const baseTables = historicalBaseTables.map(table => table === users ? v57Users : table === externalIdentities
  ? { ...table, sqliteAutoincrement: false, constraints: table.constraints.filter(key => key.name !== 'external_identities_issuer_fkey') }
  : v59ProjectTables.get(table.name) ?? table)
const identityProviderTables = model('auth-identity-providers')
const [v44MarketSources] = model('v44-market-sources')
const [v50MarketItems] = model('v50-market-items')
const marketItems = baseTables.find(table => table.name === 'market_items')
const marketSources = baseTables.find(table => table.name === v44MarketSources.name)
const marketSourcesV50 = { ...marketSources, constraints: marketSources.constraints.filter(key => key.name !== 'market_source_item_identity') }
const baseTablesV50 = baseTables.map(table => table === marketItems ? v50MarketItems : table === marketSources ? marketSourcesV50 : table)
const baseTablesV44 = baseTablesV50.map(table => table === marketSourcesV50 ? v44MarketSources : table)
const otherTables = [...managedPluginTables, ...homeWorkItemTables, ...businessDashboardTablesV64]
export const schemaTablesV46 = [...baseTablesV50, ...repositorySnapshots, ...categoryTables, ...managedSkillTablesV46, ...otherTables]
export const schemaTablesV45 = [...baseTablesV50, ...categoryTables, ...managedSkillTablesV45, ...otherTables]
export const schemaTablesV47 = [...baseTablesV50, ...repositorySnapshots, ...categoryTables, ...managedSkillTablesV48, ...otherTables]
export const schemaTablesV49 = [...baseTablesV50, ...repositorySnapshots, ...categoryTables, ...managedSkillTablesV49, ...otherTables, ...dataDictionaryTables]
export const schemaTablesV50 = [...baseTablesV50, ...repositorySnapshots, ...categoryTables, ...managedSkillTablesV50, ...otherTables, ...dataDictionaryTables]
export const schemaTablesV51 = [...baseTables, ...repositorySnapshots, ...categoryTables, ...managedSkillTables, ...otherTables, ...dataDictionaryTables]
export const schemaTablesV44 = [...baseTablesV44, ...categoryTables, ...managedSkillTablesV45, ...otherTables]
export const schemaTablesV43 = [...baseTablesV44, ...managedSkillTablesV43, ...otherTables]
export const schemaTablesV42 = schemaTablesV43.map(table => table === v45SkillInstallations ? v42SkillInstallations : table)
export const schemaTablesV41 = [...schemaTablesV43.map(table => table === v45SkillInstallations ? v41UserInstallations : table), v41ProjectInstallations]
export const schemaTablesV52 = [...schemaTablesV51, ...skillInstallGitOperationsV64]
const workDirectoryTables = model('server-work-directories')
export const schemaTablesV53 = [...schemaTablesV52, ...model('v53-server-work-directories')]
export const schemaTablesV56 = [...schemaTablesV52, ...workDirectoryTables]
export const schemaTablesV57 = [...schemaTablesV56.map(table => table.name === externalIdentities.name ? externalIdentities : table), ...identityProviderTables]
export const schemaTablesV59 = schemaTablesV57.map(table => table === v57Users ? users : table)
const currentProjectTables = new Map([...preLibraryBaseTables, ...currentManagedSkillTables]
  .filter(table => v59ProjectTables.has(table.name)).map(table => [table.name, v61ConversationTables.get(table.name) ?? table]))
export const schemaTablesV60 = schemaTablesV59.map(table => v60ProjectTables.get(table.name) ?? currentProjectTables.get(table.name) ?? table)
export const schemaTablesV61 = schemaTablesV59.filter(table => table.name !== 'project_memberships')
  .map(table => currentProjectTables.get(table.name) ?? table)
export const schemaTablesV62 = schemaTablesV61.flatMap(table => table.name === 'conversation_user_states'
  ? [legacyConversationIds, currentConversationTables.get(table.name)]
  : [v62ExpertTables.get(table.name) ?? currentConversationTables.get(table.name) ?? table])
export const schemaTablesV63 = schemaTablesV62.map(table => currentExpertTables.get(table.name) ?? table)
export const schemaTablesV64 = schemaTablesV63.flatMap(table => table.name === 'library_sources'
  ? [libraryLegacyIds, currentLibraryTables.get(table.name)]
  : [currentLibraryTables.get(table.name) ?? table])
export const schemaTablesV65 = schemaTablesV64.flatMap(table => {
  const current = workspaceRecordsByName.get(table.name) ?? table
  const additional = workspaceRecordAdditions.get(table.name)
  return additional ? [current, additional] : [current]
})
const canonicalIdentityTables = new Map([...canonicalBaseTables, ...canonicalManagedSkillTables,
  ...canonicalRepositorySnapshots, ...canonicalHomeWorkItemTables].map(table => [table.name, table]))
export const schemaTables = schemaTablesV65.flatMap(table => {
  const current = v65IdentityTables.has(table.name) ? canonicalIdentityTables.get(table.name) : table
  const alias = canonicalIdentityTables.get(recordAliases.get(table.name))
  return alias ? [current, alias] : [current]
})
export const schemaVersion = 66

export const systemSkills = [
  { id: 'skill-creator', name: 'Skill Creator', summary: 'Create or update reusable Codex skills' },
  { id: 'skill-installer', name: 'Skill Installer', summary: 'Install Codex skills from a catalog or a repository' },
]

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

export function skillMarketCategorySeedStatements(engine) {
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

export function dataDictionarySchemaStatements(engine) {
  return statementsFor(engine, dataDictionaryTables)
}

export function managedSkillSchemaStatements(engine) {
  return statementsFor(engine, managedSkillTablesV41)
}

export function skillMarketCategorySchemaStatements(engine) {
  return statementsFor(engine, categoryTables)
}

export function sqliteSkillReleaseSchemaStatements() {
  return statementsFor('sqlite', [skillReleases])
}

export const marketSourceItemIdentity = 'CREATE UNIQUE INDEX market_source_item_identity ON market_sources (workspace_id, source_code, kind, source_type)'
export const marketItemAddedConstraints = marketItems.constraints
  .filter(key => !v50MarketItems.constraints.some(previous => previous.name === key.name))
  .map(key => {
    const prefix = 'ADD CONSTRAINT ' + key.name
    if (key.kind === 'check') return prefix + ' CHECK (' + key.expression + ')'
    const columns = '(' + key.columns.join(', ') + ')'
    if (key.kind === 'unique') return prefix + ' UNIQUE ' + columns
    return prefix + ' FOREIGN KEY ' + columns + ' REFERENCES ' + key.references.table + ' (' + key.references.columns.join(', ') + ')'
  })

export function sqliteMarketItemSchemaStatements() {
  return statementsFor('sqlite', [marketItems])
}

export function sqliteMarketSourceSchemaStatements() {
  return statementsFor('sqlite', [marketSourcesV50])
}

export function projectSkillSchemaStatements(engine) {
  return statementsFor(engine, [v41ProjectInstallations])
}

// The v41 -> v42 migration must create the historical user/project table before v43 upgrades it.
export function unifiedSkillInstallationSchemaStatements(engine, tableName = v42SkillInstallations.name) {
  return statementsFor(engine, [{ ...v42SkillInstallations, name: tableName }])
}

export function systemSkillInstallationSchemaStatements(engine, tableName = v45SkillInstallations.name) {
  return statementsFor(engine, [{ ...v45SkillInstallations, name: tableName }])
}

export function repositorySnapshotSchemaStatements(engine) {
  return statementsFor(engine, repositorySnapshots)
}

export function repositoryInstallationSchemaStatements(engine, tableName) {
  return statementsFor(engine, [{ ...skillInstallations, name: tableName }])
}

export function systemSkillSeedStatements(engine, tableName = skillInstallations.name) {
  const now = auditNow[engine]
  const from = engine === 'mysql' ? ' FROM DUAL' : ''
  return systemSkills.map(({ id }) => `INSERT INTO ${tableName}
  (skill_id, scope_type, source, installed_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT '${id}', 'system', 'system', ${now}, ${now}, ${now}, 'system', 'system'${from}
WHERE NOT EXISTS (SELECT 1 FROM ${tableName} WHERE scope_type = 'system' AND skill_id = '${id}');`)
}

export function managedPluginSchemaStatements(engine) {
  return statementsFor(engine, managedPluginTables)
}

export function homeWorkItemSchemaStatements(engine) {
  return statementsFor(engine, homeWorkItemTables)
}

export function businessDashboardSchemaStatements(engine) {
  return statementsFor(engine, businessDashboardTablesV64)
}

export function businessDashboardPinSchemaStatements(engine) {
  return statementsFor(engine, businessDashboardTablesV64.filter(table => table.name === 'business_dashboard_pins'))
}

function seededSkillSchema(engine, tables, version, extraSeed = []) {
  return [...statementsFor(engine, tables), ...expertMarketTaxonomySeedStatements(engine), ...systemSkillSeedStatements(engine),
    ...skillMarketCategorySeedStatements(engine), ...extraSeed, marker(version, auditNow[engine])]
}

export function workDirectorySchemaStatements(engine) {
  return statementsFor(engine, workDirectoryTables)
}

function workDirectoryTypeValueSeed(engine, code, name, order) {
  const now = auditNow[engine]
  return `INSERT INTO data_dictionary_values (type_id, code, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT t.id, '${code}', '${name}', ${order}, ${now}, ${now}, 'system', 'system' FROM data_dictionary_types t
WHERE t.code = 'sys_server_dir_type' AND NOT EXISTS (SELECT 1 FROM data_dictionary_values v WHERE v.type_id = t.id AND v.code = '${code}');`
}

export function projectRootDirectorySeedStatement(engine) {
  return workDirectoryTypeValueSeed(engine, 'project-root-dir', '项目根目录', 30)
}

export function workDirectorySeedStatements(engine) {
  return [
    insertMissingSeed(engine, 'data_dictionary_types', ['code', 'name', 'structure'],
      ['sys_server_dir_type', '系统配置-目录类型', 'flat']),
    ...[['skill_repo_dir', 'skill仓库目录', 10], ['plugin_repo_dir', 'plugin仓库目录', 20]].map(([code, name, order]) =>
      workDirectoryTypeValueSeed(engine, code, name, order)),
  ]
}

export function schemaStatements(engine) {
  return seededSkillSchema(engine, schemaTables, schemaVersion, [...workDirectorySeedStatements(engine), projectRootDirectorySeedStatement(engine)])
}

export function schemaStatementsV65(engine) {
  return seededSkillSchema(engine, schemaTablesV65, 65, [...workDirectorySeedStatements(engine), projectRootDirectorySeedStatement(engine)])
}

export function schemaStatementsV64(engine) {
  return seededSkillSchema(engine, schemaTablesV64, 64, [...workDirectorySeedStatements(engine), projectRootDirectorySeedStatement(engine)])
}

export function businessDashboardIdentitySchemaStatements(engine, tables = businessDashboardTables) {
  return statementsFor(engine, tables)
}

export function workspaceRecordIdentitySchemaStatements(engine, tables = workspaceRecordTables) {
  return statementsFor(engine, tables)
}

export function schemaStatementsV63(engine) {
  return seededSkillSchema(engine, schemaTablesV63, 63, [...workDirectorySeedStatements(engine), projectRootDirectorySeedStatement(engine)])
}

export function libraryIdentitySchemaStatements(engine, tables = schemaTablesV64.filter(table =>
  currentLibraryTables.has(table.name) || table === libraryLegacyIds)) {
  return statementsFor(engine, tables)
}

export function schemaStatementsV62(engine) {
  return seededSkillSchema(engine, schemaTablesV62, 62, [...workDirectorySeedStatements(engine), projectRootDirectorySeedStatement(engine)])
}

export function expertIdentitySchemaStatements(engine, tables = schemaTablesV63.filter(table =>
  currentExpertTables.has(table.name) && table.name !== 'conversations' && table.name !== 'turns')) {
  return statementsFor(engine, tables)
}

export function schemaStatementsV61(engine) {
  return seededSkillSchema(engine, schemaTablesV61, 61, [...workDirectorySeedStatements(engine), projectRootDirectorySeedStatement(engine)])
}

export function conversationIdentitySchemaStatements(engine, tables = schemaTablesV62.filter(table =>
  currentConversationTables.has(table.name) || table === legacyConversationIds)) {
  return statementsFor(engine, tables)
}

export function schemaStatementsV60(engine) {
  return seededSkillSchema(engine, schemaTablesV60, 60, [...workDirectorySeedStatements(engine), projectRootDirectorySeedStatement(engine)])
}

export function sqlitePrivateProjectSchemaStatements() {
  return sqliteStatements(schemaTables.filter(table => ['projects', 'project_pins'].includes(table.name)))
}

export function schemaStatementsV59(engine) {
  return seededSkillSchema(engine, schemaTablesV59, 59, [...workDirectorySeedStatements(engine), projectRootDirectorySeedStatement(engine)])
}

export function schemaStatementsV57(engine) {
  return seededSkillSchema(engine, schemaTablesV57, 57, workDirectorySeedStatements(engine))
}

export function sqliteUserTableStatements() {
  return sqliteStatements([users])
}

export function schemaStatementsV56(engine) {
  return seededSkillSchema(engine, schemaTablesV56, 56, workDirectorySeedStatements(engine))
}

export function identityProviderSchemaStatements(engine) {
  return statementsFor(engine, identityProviderTables)
}

export function sqliteExternalIdentityStatements() {
  return statementsFor('sqlite', [externalIdentities])
}

export function schemaStatementsV53(engine) {
  return seededSkillSchema(engine, schemaTablesV53, 53, workDirectorySeedStatements(engine))
}

export function schemaStatementsV52(engine) {
  return seededSkillSchema(engine, schemaTablesV52, 52)
}

export function schemaStatementsV46(engine) {
  return seededSkillSchema(engine, schemaTablesV46, 46)
}

export function skillInstallGitSchemaStatements(engine) {
  return statementsFor(engine, skillInstallGitOperationsV64)
}

export function schemaStatementsV51(engine) {
  return seededSkillSchema(engine, schemaTablesV51, 51)
}

export function schemaStatementsV50(engine) {
  return seededSkillSchema(engine, schemaTablesV50, 50)
}

export function schemaStatementsV49(engine) {
  return seededSkillSchema(engine, schemaTablesV49, 49)
}

export function schemaStatementsV42(engine) {
  return [...statementsFor(engine, schemaTablesV42), ...expertMarketTaxonomySeedStatements(engine), marker(42, auditNow[engine])]
}

export function schemaStatementsV41(engine) {
  return [...statementsFor(engine, schemaTablesV41), ...expertMarketTaxonomySeedStatements(engine), marker(41, auditNow[engine])]
}

export function renderDatabaseSchema(engine) {
  const statements = schemaStatements(engine)
  if (engine === 'mysql') return renderMysqlScript(statements)
  const transaction = ['BEGIN;', ...statements, 'COMMIT;']
  return (engine === 'sqlite' ? ['PRAGMA foreign_keys = ON;', ...transaction] : transaction).join('\n\n') + '\n'
}
