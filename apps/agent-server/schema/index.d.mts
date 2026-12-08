export const schemaVersion: number
export const schemaTables: readonly {
  name: string
  columns: readonly { name: string; type: string; identity?: boolean; byteLimit?: number; precision?: number }[]
}[]
export function schemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function managedSkillSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function homeWorkItemSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function businessDashboardSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function businessDashboardPinSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function managedPluginSchemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function renderDatabaseSchema(engine: 'postgres' | 'mysql' | 'sqlite'): string
