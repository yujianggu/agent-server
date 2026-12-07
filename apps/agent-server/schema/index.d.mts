export const schemaVersion: number
export const expertAccessVersion: number
export const expertAvailabilityVersion: number
export const expertMarketTaxonomyVersion: number
export const marketCatalogVersion: number
export const expertAccessTables: readonly string[]
export const expertMarketTaxonomyTables: readonly string[]
export const marketCatalogTables: readonly string[]
export const schemaTables: readonly {
  name: string
  columns: readonly { name: string; type: string; identity?: boolean; byteLimit?: number; precision?: number }[]
}[]
export function schemaStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function expertCatalogStatements(engine: 'postgres' | 'mysql' | 'sqlite', version: number, existingTables: readonly string[], existingForeignKeys: readonly string[], hasListingCategory: boolean): string[]
export function marketCatalogStatements(engine: 'postgres' | 'mysql' | 'sqlite', existingTables: readonly string[], existingIndexes: readonly string[], existingForeignKeys: readonly string[]): string[]
export function expertMarketTaxonomySeedStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function qualitySafetyCategorySeedStatements(engine: 'postgres' | 'mysql' | 'sqlite'): string[]
export function renderDatabaseSchema(engine: 'postgres' | 'mysql' | 'sqlite'): string
