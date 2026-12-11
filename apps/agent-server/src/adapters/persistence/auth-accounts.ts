import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { hash, verify } from '@node-rs/argon2'
import { withAuditUser } from '../../audit-actor.js'
import {
  normalizeAccountPassword, normalizeLoginEmail, normalizeLoginIdentifier, parseNewAccountPassword,
  type Account, type AccountIdentity, type AccountInvite, type AccountToken,
  type AuthAccounts, type BoundExternalIdentity, type ExternalIdentity, type PasswordIdentity, type PlatformRole,
} from '../../modules/auth/accounts.js'
import type { Database, Transaction } from './database.js'
import { createPlatformUser } from './create-platform-user.js'
import { syncIdentityProviders } from './auth-identity-providers.js'
import { ServiceError } from '../../service-error.js'
import { ensurePersonalProject } from './personal-project.js'

// The library defaults to Argon2id. Keep the work factors explicit.
const passwordHashOptions = { memoryCost: 19 * 1024, timeCost: 2, parallelism: 1 }
const oneTimeTokenPattern = /^[A-Za-z0-9_-]{43}$/
const inviteLifetimeMs = 48 * 60 * 60 * 1000
const resetLifetimeMs = 30 * 60 * 1000

type GrantKind = 'invite' | 'reset'
type Grant = { email: string; user_id: string | null; display_name: string }
type Credential = PasswordIdentity & { passwordHash: string | null }
const credentialColumns = { email: 'c.email', username: 'u.username', userId: 'c.user_id' } as const

class InviteConflict extends Error {}

function tokenDigest(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

function grantDetails(now: Date, lifetimeMs: number): AccountToken {
  return { token: randomBytes(32).toString('base64url'), expiresAt: new Date(now.getTime() + lifetimeMs) }
}

function validExternalIdentity({ issuer, subject }: ExternalIdentity) {
  return issuer.length > 0 && Buffer.byteLength(issuer) <= 2048 && /^[\x20-\x7e]{1,255}$/.test(subject)
}

async function lockActiveAccount(tx: Transaction, userId: string, authVersion?: number) {
  const [user] = await tx.rows(`
    SELECT user_id FROM users WHERE user_id = $1 AND active AND (auth_version = $2 OR $2 IS NULL) FOR UPDATE
  `, [userId, authVersion ?? null])
  return Boolean(user)
}

async function isPlatformAdmin(tx: Transaction, userId: string) {
  const [admin] = await tx.rows("SELECT id FROM users WHERE user_id = $1 AND active AND platform_role = 'admin'", [userId])
  return Boolean(admin)
}

async function changeAccountAccess(tx: Transaction, userId: string, actorUserId: string | undefined,
  change: { role: PlatformRole } | { active: boolean }, now: () => Date) {
  // All platform role and status changes take this lock, including the first admin grant.
  await tx.rows('SELECT id FROM schema_migrations ORDER BY id LIMIT 1 FOR UPDATE')
  if (actorUserId !== undefined && !await isPlatformAdmin(tx, actorUserId)) throw new ServiceError('FORBIDDEN', 403)
  const [user] = await tx.rows<{ platform_role: PlatformRole; active: boolean }>(
    'SELECT platform_role, active FROM users WHERE user_id = $1 FOR UPDATE', [userId])
  if (!user) return false
  const unchanged = 'role' in change ? change.role === user.platform_role : change.active === user.active
  if (unchanged) return true
  if (user.active && user.platform_role === 'admin') {
    const [other] = await tx.rows("SELECT id FROM users WHERE active AND platform_role = 'admin' AND user_id <> $1 LIMIT 1", [userId])
    if (!other) return false
  }
  if ('role' in change) {
    await tx.run('UPDATE users SET platform_role = $2 WHERE user_id = $1', [userId, change.role])
  } else {
    await tx.run('UPDATE users SET active = $2, auth_version = auth_version + 1 WHERE user_id = $1', [userId, change.active])
    if (!change.active) {
      await tx.run('UPDATE auth_account_tokens SET consumed_at = $2 WHERE user_id = $1 AND consumed_at IS NULL', [userId, now()])
    }
  }
  return true
}

export const localAdminEmail = 'admin@example.test'

async function issueInvitation(tx: Transaction, email: string, name: string, userId: string | undefined, now: Date) {
  const grant = grantDetails(now, inviteLifetimeMs)
  if (userId !== undefined && !(await lockActiveAccount(tx, userId))) return null
  const issued = await tx.run(`
    INSERT INTO auth_account_tokens (token_digest, kind, email, user_id, display_name, expires_at)
    SELECT $1, 'invite', $2, $3, $4, $5
    WHERE NOT EXISTS (SELECT 1 FROM local_credentials WHERE email = $2 OR user_id = $3)
      AND NOT EXISTS (
        SELECT 1 FROM users WHERE display_name = $4 AND ($3 IS NULL OR EXISTS (
          SELECT 1 FROM users WHERE user_id = $3 AND display_name = ''
        ))
      )
  `, [tokenDigest(grant.token), email, userId ?? null, name, grant.expiresAt])
  return issued ? grant : null
}

export async function bootstrapLocalAdmin(database: Database, onInvite: (grant: AccountToken) => Promise<void>): Promise<boolean> {
  return withAuditUser('system', () => database.transaction(async tx => {
    await tx.rows('SELECT id FROM schema_migrations ORDER BY id LIMIT 1 FOR UPDATE')
    const userId = randomUUID()
    const created = await tx.run(`
      INSERT INTO users (user_id, username, display_name, platform_role)
      SELECT $1, 'admin', 'admin', 'admin' WHERE NOT EXISTS (SELECT 1 FROM users)
    `, [userId])
    if (!created) return false

    // A pending invitation from before bootstrap must not claim the default administrator email.
    const now = new Date()
    await tx.run(`
      UPDATE auth_account_tokens SET consumed_at = $2
      WHERE email = $1 AND kind = 'invite' AND user_id IS NULL AND consumed_at IS NULL
    `, [localAdminEmail, now])
    const grant = await issueInvitation(tx, localAdminEmail, 'admin', userId, now)
    if (!grant) throw new Error('Could not issue the initial local administrator invitation')
    await onInvite(grant)
    return true
  }))
}

export function createDatabaseAccounts(database: Database, options: { now?: () => Date } = {}): AuthAccounts {
  const now = options.now ?? (() => new Date())
  let dummyPasswordHash: Promise<string> | undefined

  async function passwordVersionMatches(userId: string, version: number, authVersion?: number) {
    const [match] = await database.transaction((tx) => tx.rows(`
      SELECT 1 FROM local_credentials c JOIN users u ON u.user_id = c.user_id
      WHERE c.user_id = $1 AND c.version = $2 AND u.active
        AND (u.auth_version = $3 OR $3 IS NULL)
    `, [userId, version, authVersion ?? null]))
    return Boolean(match)
  }

  async function verifiedPassword(password: string, field: keyof typeof credentialColumns, identifier: string,
    beforeVerify?: (userId: string | null) => void): Promise<PasswordIdentity | null> {
    const [row] = await database.transaction((tx) => tx.rows<Credential>(`
      SELECT c.user_id AS "userId", CASE WHEN u.active THEN c.password_hash END AS "passwordHash",
        c.version, u.auth_version AS "authVersion"
      FROM local_credentials c JOIN users u ON u.user_id = c.user_id
      WHERE ${credentialColumns[field]} = $1
    `, [identifier]))
    beforeVerify?.(row?.userId ?? null)
    const normalized = normalizeAccountPassword(password)
    if (!normalized) return null
    dummyPasswordHash ??= hash(randomBytes(32), passwordHashOptions)
    const fallback = await dummyPasswordHash
    const passwordMatches = await verify(row?.passwordHash ?? fallback, normalized)
    if (!row?.passwordHash || !passwordMatches || !(await passwordVersionMatches(row.userId, row.version, row.authVersion))) return null
    return { userId: row.userId, version: row.version, authVersion: row.authVersion }
  }

  async function pendingGrant(tx: Transaction, digest: string, kind: GrantKind) {
    const [grant] = await tx.rows<Grant>(`
      SELECT email, user_id, display_name FROM auth_account_tokens
      WHERE token_digest = $1 AND kind = $2 AND consumed_at IS NULL AND expires_at > $3
    `, [digest, kind, now()])
    return grant
  }

  async function acceptInvite(token: string, password: string) {
    if (!oneTimeTokenPattern.test(token)) return null
    const digest = tokenDigest(token)
    const pending = await database.transaction((tx) => pendingGrant(tx, digest, 'invite'))
    if (!pending) return null
    const userId = pending.user_id ?? randomUUID()
    const passwordHash = await hash(parseNewAccountPassword(password), passwordHashOptions)
    try {
      return await withAuditUser(userId, () => database.transaction(async (tx) => {
        if (pending.user_id && !(await lockActiveAccount(tx, pending.user_id))) return null
        const claimed = await tx.run(`
          UPDATE auth_account_tokens SET consumed_at = $2
          WHERE token_digest = $1 AND kind = 'invite' AND consumed_at IS NULL AND expires_at > $2
            AND (user_id = $3 OR (user_id IS NULL AND $3 IS NULL))
        `, [digest, now(), pending.user_id])
        if (!claimed) return null
        const [grant] = await tx.rows<Grant>(`
          SELECT email, user_id, display_name FROM auth_account_tokens WHERE token_digest = $1
        `, [digest])
        if (!grant) throw new InviteConflict()
        const displayName = grant.display_name || grant.email.slice(0, grant.email.indexOf('@'))
        try {
          if (!grant.user_id) {
            if (await createPlatformUser(tx, userId, displayName) !== 'created') throw new InviteConflict()
          } else {
            await tx.run("UPDATE users SET display_name = $2 WHERE user_id = $1 AND display_name = ''", [userId, displayName])
          }
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === '23505') throw new InviteConflict()
          throw error
        }
        const credential = await tx.run(`
          INSERT INTO local_credentials (user_id, email, password_hash) VALUES ($1, $2, $3)
          ON CONFLICT DO NOTHING
        `, [userId, grant.email, passwordHash])
        if (!credential) throw new InviteConflict()
        await ensurePersonalProject(tx, { userId })
        return { userId }
      }))
    } catch (error) {
      if (error instanceof InviteConflict) return null
      throw error
    }
  }

  async function createReset(input: string) {
    const email = normalizeLoginEmail(input)
    if (!email) return null
    const grant = grantDetails(now(), resetLifetimeMs)
    return database.transaction(async (tx) => {
      const [credential] = await tx.rows<{ user_id: string }>('SELECT user_id FROM local_credentials WHERE email = $1', [email])
      if (!credential || !(await lockActiveAccount(tx, credential.user_id))) return null
      await tx.run(`
        INSERT INTO auth_account_tokens (token_digest, kind, email, user_id, expires_at)
        VALUES ($1, 'reset', $2, $3, $4)
      `, [tokenDigest(grant.token), email, credential.user_id, grant.expiresAt])
      return grant
    })
  }

  async function resetPassword(token: string, password: string) {
    if (!oneTimeTokenPattern.test(token)) return null
    const digest = tokenDigest(token)
    const pending = await database.transaction((tx) => pendingGrant(tx, digest, 'reset'))
    if (!pending?.user_id) return null
    const userId = pending.user_id
    const passwordHash = await hash(parseNewAccountPassword(password), passwordHashOptions)
    return withAuditUser(userId, () => database.transaction(async (tx) => {
      if (!(await lockActiveAccount(tx, userId))) return null
      const grant = await pendingGrant(tx, digest, 'reset')
      if (grant?.user_id !== userId) return null
      const updated = await tx.run(`
        UPDATE local_credentials SET password_hash = $2, version = version + 1
        WHERE user_id = $1 AND email = $3
      `, [userId, passwordHash, grant.email])
      if (!updated) return null
      await tx.run('UPDATE users SET auth_version = auth_version + 1 WHERE user_id = $1', [userId])
      await tx.run(`
        UPDATE auth_account_tokens SET consumed_at = $2 WHERE user_id = $1 AND kind = 'reset' AND consumed_at IS NULL
      `, [userId, now()])
      return { userId }
    }))
  }

  return {
    async activeUser(userId) {
      const [user] = await database.transaction((tx) => tx.rows<Account>(`
        SELECT user_id AS id, username, display_name AS "displayName", avatar_key AS "avatarKey",
          platform_role AS "platformRole", auth_version AS "authVersion" FROM users WHERE user_id = $1 AND active
      `, [userId]))
      return user ?? null
    },
    async updateProfile(userId, authVersion, { displayName, avatarKey }) {
      try {
        return await database.transaction(async tx => {
          if (!(await lockActiveAccount(tx, userId, authVersion))) return false
          await tx.run('UPDATE users SET display_name = $2, avatar_key = $3 WHERE user_id = $1', [userId, displayName, avatarKey])
          return true
        })
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === '23505') throw new ServiceError('DISPLAY_NAME_TAKEN', 409)
        throw error
      }
    },
    async hasLocalPassword(userId) {
      const [credential] = await database.transaction((tx) => tx.rows(`
        SELECT 1 FROM local_credentials c JOIN users u ON u.user_id = c.user_id WHERE c.user_id = $1 AND u.active
      `, [userId]))
      return Boolean(credential)
    },
    isPlatformAdmin(userId) {
      return database.transaction(tx => isPlatformAdmin(tx, userId))
    },
    recordSuccessfulLogin(userId, authVersion) {
      return database.transaction(async tx => {
        if (!await lockActiveAccount(tx, userId, authVersion)) return false
        const utcNow = tx.engine === 'postgres' ? "(clock_timestamp() AT TIME ZONE 'UTC')" : 'clock_timestamp()'
        await tx.run(`UPDATE users SET last_login_at = ${utcNow} WHERE user_id = $1`, [userId])
        return true
      })
    },
    async authenticatePassword(identifier, password, beforeVerify) {
      const normalized = normalizeLoginIdentifier(identifier)
      return normalized ? verifiedPassword(password, normalized.includes('@') ? 'email' : 'username', normalized, beforeVerify) : null
    },
    passwordVersionMatches,
    async verifyUserPassword(userId, password) {
      return Boolean(await verifiedPassword(password, 'userId', userId))
    },
    async createInvite({ email: input, userId, displayName }: AccountInvite) {
      const email = normalizeLoginEmail(input)
      if (!email || (displayName?.trim().length ?? 0) > 100) return null
      const name = displayName?.trim() || email.slice(0, email.indexOf('@'))
      return database.transaction(tx => issueInvitation(tx, email, name, userId, now()))
    },
    acceptInvite,
    createReset,
    resetPassword,
    setUserActive(userId, active, actorUserId) {
      return database.transaction(tx => changeAccountAccess(tx, userId, actorUserId, { active }, now))
    },
    setPlatformRole(userId, role, actorUserId) {
      return database.transaction(tx => changeAccountAccess(tx, userId, actorUserId, { role }, now))
    },
    syncIdentityProviders(providers, options) {
      return database.transaction(tx => syncIdentityProviders(tx, providers, options?.disableMissing ?? true))
    },
    async listExternalIdentities(userId) {
      const rows = await database.transaction(tx => tx.rows<Omit<BoundExternalIdentity, 'id'> & { id: number | string }>(`
        SELECT i.id, p.provider_code AS "providerCode", p.display_name AS "displayName", i.subject
        FROM external_identities i JOIN auth_identity_providers p ON p.issuer = i.issuer
        WHERE i.user_id = $1 ORDER BY p.provider_code, i.id
      `, [userId]))
      return rows.map(row => ({ ...row, id: String(row.id) }))
    },
    async unbindExternalIdentity({ userId, authVersion, id }) {
      if (!/^[1-9][0-9]{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) return false
      return database.transaction(async tx => {
        // Keep potential fallback channels enabled until the removal commits.
        await tx.rows('SELECT id FROM auth_identity_providers ORDER BY id FOR SHARE')
        if (!(await lockActiveAccount(tx, userId, authVersion))) return false
        const [alternative] = await tx.rows(`
          SELECT 1 FROM local_credentials WHERE user_id = $1 AND verified_at IS NOT NULL
          UNION ALL
          SELECT 1 FROM external_identities i JOIN auth_identity_providers p ON p.issuer = i.issuer
          WHERE i.user_id = $1 AND i.id <> $2 AND p.enabled
          LIMIT 1
        `, [userId, id])
        if (!alternative) return false
        return Boolean(await tx.run('DELETE FROM external_identities WHERE id = $1 AND user_id = $2', [id, userId]))
      })
    },
    async bindExternalIdentity({ issuer, subject, userId, authVersion }) {
      if (!validExternalIdentity({ issuer, subject })) return false
      return database.transaction(async (tx) => {
        const [provider] = await tx.rows('SELECT 1 FROM auth_identity_providers WHERE issuer = $1 AND enabled FOR SHARE', [issuer])
        if (!provider || !(await lockActiveAccount(tx, userId, authVersion))) return false
        await tx.run(`
          INSERT INTO external_identities (issuer, subject, user_id) VALUES ($1, $2, $3)
          ON CONFLICT (issuer, subject) DO NOTHING
        `, [issuer, subject, userId])
        const [binding] = await tx.rows<{ user_id: string }>(`
          SELECT user_id FROM external_identities WHERE issuer = $1 AND subject = $2
        `, [issuer, subject])
        return binding?.user_id === userId
      })
    },
    async resolveExternalIdentity(identity) {
      if (!validExternalIdentity(identity)) return null
      const [user] = await database.transaction((tx) => tx.rows<AccountIdentity>(`
        SELECT u.user_id AS "userId", u.auth_version AS "authVersion"
        FROM external_identities i JOIN users u ON u.user_id = i.user_id
        JOIN auth_identity_providers p ON p.issuer = i.issuer
        WHERE i.issuer = $1 AND i.subject = $2 AND u.active AND p.enabled
      `, [identity.issuer, identity.subject]))
      return user ?? null
    },
  }
}
