import { createDatabaseSessionAuth } from './adapters/persistence/auth-sessions.js'
import type { Database } from './adapters/persistence/database.js'
import type { SessionAuth } from './modules/auth/session-auth.js'

export function createSessionAuth(database: Database, env: NodeJS.ProcessEnv): SessionAuth {
  const configured = env.AGENT_SESSION_TTL_SECONDS ?? '43200'
  const ttlSeconds = Number(configured)
  if (!/^\d+$/.test(configured) || !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 2_592_000) {
    throw new Error('AGENT_SESSION_TTL_SECONDS must be between 1 and 2592000')
  }
  return createDatabaseSessionAuth(database, { ttlMs: ttlSeconds * 1000 })
}
