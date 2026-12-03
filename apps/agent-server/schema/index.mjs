import { readFileSync } from 'node:fs'
import { mysqlStatements } from './mysql.mjs'
import { postgresStatements } from './postgres.mjs'
import { epochMilliseconds, sqliteStatements } from './sqlite.mjs'

export const schemaTables = ['core', 'catalog'].flatMap((name) =>
  JSON.parse(readFileSync(new URL(`./model/${name}.json`, import.meta.url), 'utf8')))

export const schemaVersion = 23

// Bootstrap runs before the application's audited transaction wrapper exists.
function marker(now) {
  return `INSERT INTO schema_migrations (version, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES (${schemaVersion}, ${now}, ${now}, 'system', 'system');`
}

export function schemaStatements(engine) {
  switch (engine) {
    case 'postgres': return [...postgresStatements(schemaTables), marker('CURRENT_TIMESTAMP(3)')]
    case 'mysql': return [...mysqlStatements(schemaTables), marker('UTC_TIMESTAMP(3)')]
    case 'sqlite': return [...sqliteStatements(schemaTables), marker(epochMilliseconds)]
    default: throw new Error('数据库类型必须是 postgres、mysql 或 sqlite')
  }
}

export function renderDatabaseSchema(engine) {
  const statements = schemaStatements(engine)
  const transaction = engine === 'mysql' ? statements : ['BEGIN;', ...statements, 'COMMIT;']
  return (engine === 'sqlite' ? ['PRAGMA foreign_keys = ON;', ...transaction] : transaction).join('\n\n') + '\n'
}
