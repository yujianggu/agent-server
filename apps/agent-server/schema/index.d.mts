export const schemaVersion: number
export const schemaTables: readonly {
  name: string
  utcTimestamps?: boolean
  sqliteAutoincrement?: boolean
  columns: readonly { name: string; type: string; identity?: boolean; byteLimit?: number; precision?: number; utcTimestamp?: boolean; generatedValue?: string }[]
  constraints: readonly { name: string; kind: string; columns?: readonly string[]; references?: { table: string; columns: readonly string[] } }[]
  indexes: readonly { name: string; unique: boolean; columns: readonly string[]; where?: string }[]
}[]
export const systemSkills: readonly { id: string; name: string; summary: string }[]
export const skillTableRenamesV50: readonly (readonly [string, string])[]
export const schemaTablesV65: typeof schemaTables
export function schemaStatementsV65(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export const schemaTablesV64: typeof schemaTables
export function schemaStatementsV64(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function businessDashboardIdentitySchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite', tables?: typeof schemaTables): string[]
export function workspaceRecordIdentitySchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite', tables?: typeof schemaTables): string[]
export const schemaTablesV63: typeof schemaTables
export function schemaStatementsV63(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function libraryIdentitySchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite', tables?: typeof schemaTables): string[]
export const schemaTablesV62: typeof schemaTables
export function schemaStatementsV62(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function expertIdentitySchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite', tables?: typeof schemaTables): string[]
export const schemaTablesV61: typeof schemaTables
export function schemaStatementsV61(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function conversationIdentitySchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite', tables?: typeof schemaTables): string[]
export const schemaTablesV60: typeof schemaTables
export function schemaStatementsV60(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function sqlitePrivateProjectSchemaStatements(): string[]
export const schemaTablesV59: typeof schemaTables
export function schemaStatementsV59(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export const schemaTablesV57: typeof schemaTables
export function schemaStatementsV57(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function sqliteUserTableStatements(): string[]
export const schemaTablesV56: typeof schemaTables
export function schemaStatementsV56(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function identityProviderSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function sqliteExternalIdentityStatements(): string[]
export const schemaTablesV53: typeof schemaTables
export function schemaStatementsV53(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export const schemaTablesV52: typeof schemaTables
export function schemaStatementsV52(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function workDirectorySchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function workDirectorySeedStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function projectRootDirectorySeedStatement(engine: 'postgres' | 'mysql' | 'sqlite'): string
export const schemaTablesV51: typeof schemaTables
export function skillInstallGitSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function schemaStatementsV51(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export const schemaTablesV50: typeof schemaTables
export function schemaStatementsV50(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function schemaStatementsV46(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export const marketSourceItemIdentity: string
export const marketItemAddedConstraints: readonly string[]
export function sqliteMarketItemSchemaStatements(): string[]
export const schemaTablesV49: typeof schemaTables
export function schemaStatementsV49(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export const schemaTablesV47: typeof schemaTables
export function dataDictionarySchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export const schemaTablesV46: typeof schemaTables
export const schemaTablesV45: typeof schemaTables
export function repositorySnapshotSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function repositoryInstallationSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite', tableName: string): string[]
export const schemaTablesV44: typeof schemaTables
export function sqliteMarketSourceSchemaStatements(): string[]
export const schemaTablesV43: typeof schemaTables
export function skillMarketCategorySchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function skillMarketCategorySeedStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function sqliteSkillReleaseSchemaStatements(): string[]
export const schemaTablesV42: typeof schemaTables
export function schemaStatementsV42(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function systemSkillInstallationSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite', tableName?: string): string[]
export function systemSkillSeedStatements(engine: 'postgres' | 'mysql' | 'sqlite', tableName?: string): string[]
export const schemaTablesV41: typeof schemaTables
export function schemaStatementsV41(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function unifiedSkillInstallationSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite', tableName?: string): string[]
export function schemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function managedSkillSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function homeWorkItemSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function businessDashboardSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function businessDashboardPinSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function projectSkillSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function managedPluginSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function renderDatabaseSchema(engine: 'postgres' | 'mysql' | 'sqlite'): string
