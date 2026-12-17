import { auditDatabase } from './audit-transaction.js'
import { isAbsolute } from 'node:path'
import { initialize } from './initialize.js'
import { openMysqlConnection } from './mysql-connection.js'
import { openPgliteConnection, openPostgresConnection } from './postgres-connections.js'
import { openSqliteConnection } from './sqlite-connection.js'

export type Engine = 'postgres' | 'mysql' | 'sqlite'

export interface Transaction {
  readonly engine?: Engine
  rows<T extends Record<string, unknown>>(sql: string, values?: unknown[]): Promise<T[]>
  run(sql: string, values?: unknown[]): Promise<number>
  exec(sql: string): Promise<void>
}

export interface Database {
  transaction<T>(query: (tx: Transaction) => Promise<T>): Promise<T>
  close(): Promise<void>
}

export interface DatabaseOptions {
  databaseUrl?: string
  dataDir?: string
  localDirectorySeed?: { projectRootOverride?: string }
}

type Target = { engine: 'pglite', path?: string } | { engine: Engine, path: string }

export function databaseTarget({ databaseUrl, dataDir }: DatabaseOptions): Target {
  if (!databaseUrl) return { engine: 'pglite', path: dataDir }
  const invalid = () => new Error('Invalid DATABASE_URL. Expected postgres://, mysql:// or sqlite: with a database name or absolute path')
  if (databaseUrl.startsWith('sqlite:')) {
    const path = databaseUrl.slice(7).replace(/^\/\/\//, '/')
    if ((!isAbsolute(path) && path !== ':memory:') || path.startsWith('//') || /[?#\0]/.test(path)) throw invalid()
    return { engine: 'sqlite', path }
  }
  let url: URL
  try { url = new URL(databaseUrl) } catch { throw invalid() }
  if (!url.hostname || url.pathname.length < 2 || url.hash) throw invalid()
  if (url.protocol === 'postgres:' || url.protocol === 'postgresql:') {
    return { engine: 'postgres', path: databaseUrl }
  }
  if (url.protocol === 'mysql:' && !url.searchParams.has('multipleStatements')) {
    return { engine: 'mysql', path: databaseUrl }
  }
  throw invalid()
}

async function connect(target: Target): Promise<Database> {
  switch (target.engine) {
    case 'pglite': return openPgliteConnection(target.path)
    case 'postgres': return openPostgresConnection(target.path)
    case 'mysql': return openMysqlConnection(target.path)
    case 'sqlite': return openSqliteConnection(target.path)
  }
}

export async function openDatabase(options: DatabaseOptions): Promise<Database> {
  const target = databaseTarget(options)
  const database = await connect(target)
  try {
    await initialize(database, target.engine === 'pglite' ? 'postgres' : target.engine,
      target.engine === 'pglite' || target.engine === 'sqlite' ? options.localDirectorySeed : undefined)
    return auditDatabase(database)
  } catch (error) {
    await database.close()
    throw error
  }
}
