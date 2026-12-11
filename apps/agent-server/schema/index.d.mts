export const schemaVersion: number
export const schemaTables: readonly {
  name: string
  utcTimestamps?: boolean
  sqliteAutoincrement?: boolean
  columns: readonly { name: string; type: string; nullable: boolean; identity?: boolean; byteLimit?: number; precision?: number; utcTimestamp?: boolean; generatedValue?: string }[]
  constraints: readonly { name: string; kind: string; columns?: readonly string[]; references?: { table: string; columns: readonly string[] } }[]
  indexes: readonly { name: string; unique: boolean; columns: readonly string[]; where?: string }[]
}[]
export const systemSkills: readonly { id: string; name: string; summary: string }[]
export function mysqlStagedColumns(table: (typeof schemaTables)[number]): ReadonlySet<string>
export function systemSkillSeedStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function schemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function renderDatabaseSchema(engine: 'postgres' | 'mysql' | 'sqlite'): string
