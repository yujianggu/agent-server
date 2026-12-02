import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { AuthenticatedSession, SessionAuth } from '../../modules/auth/session-auth.js'
import type { Database } from './database.js'

const hourMs = 60 * 60 * 1_000
const defaultLifetimeMs = 12 * hourMs
const maxLifetimeMs = 30 * 24 * hourMs
const credentialPattern = /^[A-Za-z0-9_-]{43}$/

type SessionOptions = { ttlMs?: number }

function credentialDigest(credential: string) {
  return createHash('sha256').update(credential).digest('hex')
}

export function createDatabaseSessionAuth(database: Database, { ttlMs = defaultLifetimeMs }: SessionOptions = {}): SessionAuth {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > maxLifetimeMs) {
    throw new Error('Session lifetime must be between 1 millisecond and 30 days')
  }

  return {
    async issue(userId, accountVersion) {
      const credential = randomBytes(32).toString('base64url')
      const [record] = await database.transaction((tx) => tx.rows<{ expires_at: Date }>(`
        INSERT INTO auth_sessions (id, user_id, account_version, credential_digest, expires_at)
        VALUES ($1, $2, $3, $4, clock_timestamp() + $5::double precision * interval '1 millisecond')
        RETURNING expires_at
      `, [randomUUID(), userId, accountVersion, credentialDigest(credential), ttlMs]))
      if (!record) throw new Error('Expected inserted session')
      return { credential, expiresAt: record.expires_at }
    },
    async authenticate(credential) {
      if (credential.length !== 43 || !credentialPattern.test(credential)) return null
      const [session] = await database.transaction((tx) => tx.rows<AuthenticatedSession>(`
        SELECT id AS "sessionId", user_id AS "userId", account_version AS "accountVersion"
        FROM auth_sessions
        WHERE credential_digest = $1 AND revoked_at IS NULL AND expires_at > clock_timestamp()
      `, [credentialDigest(credential)]))
      return session ?? null
    },
    async isActive({ sessionId, userId, accountVersion }) {
      const [session] = await database.transaction((tx) => tx.rows(`
        SELECT 1 FROM auth_sessions
        WHERE id = $1 AND user_id = $2 AND account_version = $3
          AND revoked_at IS NULL AND expires_at > clock_timestamp()
      `, [sessionId, userId, accountVersion]))
      return Boolean(session)
    },
    async revoke(sessionId) {
      await database.transaction((tx) => tx.rows(`
        UPDATE auth_sessions SET revoked_at = clock_timestamp() WHERE id = $1 AND revoked_at IS NULL
      `, [sessionId]))
    },
    async revokeAll(userId) {
      await database.transaction((tx) => tx.rows(`
        UPDATE auth_sessions SET revoked_at = clock_timestamp() WHERE user_id = $1 AND revoked_at IS NULL
      `, [userId]))
    },
  }
}
