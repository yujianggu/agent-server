import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { AuthenticatedSession } from '../../modules/auth/session-auth.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import { databaseDeadline } from '../persistence/auth-clock.js'
import type { Database } from '../persistence/database.js'
import type { FeishuOAuthConfig } from './config.js'
import { createFeishuRemote, type FeishuTokens } from './remote.js'

type Flow = { user_id: string; code_verifier: string; started_at: Date }
type Grant = {
  subject: string
  version: string
  sealed_tokens: string
  access_expires_at: Date
  refresh_expires_at: Date | null
}
type ExchangedTokens = { access: string; refresh?: string }
const storedTokens = z.object({ access: z.string(), refresh: z.string().optional() })
const boundedNonce = /^[A-Za-z0-9_-]{43}$/
const boundedCode = /^[A-Za-z0-9_-]+$/
const refreshSkewMs = 30_000
const randomCredential = () => randomBytes(32).toString('base64url')
const hash = (text: string) => createHash('sha256').update(text)

const activeSession = `
  u.user_id = s.user_id AND u.active
  AND s.account_version = u.auth_version AND s.revoked_at IS NULL
  AND s.expires_at > clock_timestamp()
`

export function createFeishuOAuth(database: Database, config: FeishuOAuthConfig, options: { fetch?: typeof fetch } = {}) {
  const remote = createFeishuRemote(config, options.fetch ?? fetch)
  const refreshing = new Map<string, Promise<string | null>>()
  const grantScope = (actor: Actor) => [actor.userId, config.clientId, config.tenantKey]

  function seal(actor: Actor, subject: string, tokens: FeishuTokens) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', config.encryptionKey, iv)
    cipher.setAAD(Buffer.from(JSON.stringify([...grantScope(actor), subject])))
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify({ access: tokens.access_token, refresh: tokens.refresh_token })), cipher.final(),
    ])
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
  }

  function unseal(actor: Actor, grant: Grant): ExchangedTokens {
    try {
      const sealed = Buffer.from(grant.sealed_tokens, 'base64url')
      const decipher = createDecipheriv('aes-256-gcm', config.encryptionKey, sealed.subarray(0, 12), { authTagLength: 16 })
      decipher.setAuthTag(sealed.subarray(12, 28))
      decipher.setAAD(Buffer.from(JSON.stringify([...grantScope(actor), grant.subject])))
      const decoded = Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8')
      return storedTokens.parse(JSON.parse(decoded))
    } catch {
      throw new ServiceError('LIBRARY_FEISHU_UNAVAILABLE', 502)
    }
  }

  function timestamps(tokens: FeishuTokens, from: number) {
    return [
      new Date(from + tokens.expires_in * 1_000),
      tokens.refresh_token && tokens.refresh_token_expires_in
        ? new Date(from + tokens.refresh_token_expires_in * 1_000) : null,
    ]
  }

  async function begin(actor: Actor, session: AuthenticatedSession) {
    if (session.userId !== actor.userId) throw new ServiceError('AUTH_CONTEXT_CHANGED', 409)
    const state = randomCredential()
    const verifier = randomCredential()
    const inserted = await database.transaction(async (tx) => {
      await tx.run(`DELETE FROM library_feishu_flows
        WHERE expires_at <= clock_timestamp() OR (session_id = $1 AND user_id = $2)`,
      [session.sessionId, actor.userId])
      const expiresAt = await databaseDeadline(tx, 10 * 60_000)
      return tx.run(`
        INSERT INTO library_feishu_flows (state_digest, user_id, session_id, client_id, tenant_key, code_verifier, expires_at)
        SELECT $1, s.user_id, s.session_id, $4, $5, $6, $7
        FROM auth_sessions s, users u
        WHERE s.user_id = $2 AND s.session_id = $3 AND ${activeSession}
      `, [hash(state).digest('hex'), actor.userId, session.sessionId, config.clientId, config.tenantKey, verifier, expiresAt])
    })
    if (!inserted) throw new ServiceError('FORBIDDEN', 403)
    return remote.authorize(state, hash(verifier).digest('base64url'))
  }

  async function consume(state: string, session: AuthenticatedSession) {
    const digest = hash(state).digest('hex')
    return database.transaction(async tx => {
      const [row] = await tx.rows<Flow>(`
        SELECT f.user_id, f.code_verifier, f.started_at
        FROM library_feishu_flows f, auth_sessions s, users u
        WHERE f.state_digest = $1 AND f.session_id = $2 AND f.user_id = $3
          AND f.client_id = $4 AND f.tenant_key = $5
          AND s.session_id = f.session_id AND s.user_id = f.user_id AND ${activeSession}
        FOR UPDATE
      `, [digest, session.sessionId, session.userId, config.clientId, config.tenantKey])
      if (!row) return null
      const claimed = await tx.run(
        'DELETE FROM library_feishu_flows WHERE state_digest = $1 AND expires_at > clock_timestamp()', [digest],
      )
      return claimed ? row : null
    })
  }

  async function bind(actor: Actor, flow: Flow, session: AuthenticatedSession, subject: string, tokens: FeishuTokens, from: number) {
    const [accessExpires, refreshExpires] = timestamps(tokens, from)
    try {
      return await database.transaction(async tx => {
        const [active] = await tx.rows<{ account_version: number }>(`
          SELECT s.account_version FROM auth_sessions s, users u
          WHERE s.user_id = $1 AND s.session_id = $2 AND ${activeSession}
          FOR UPDATE
        `, [actor.userId, session.sessionId])
        if (!active) return false

        // The subject has its own unique key. Never let a collision update someone else's grant.
        const values = [...grantScope(actor), subject, active.account_version, seal(actor, subject, tokens),
          accessExpires, refreshExpires, randomUUID(), flow.started_at]
        const updated = await tx.run(`
          UPDATE library_feishu_grants SET client_id = $2, tenant_key = $3, subject = $4,
            account_version = $5, sealed_tokens = $6, access_expires_at = $7, refresh_expires_at = $8,
            version = $9, started_at = $10, refresh_lease = NULL, refresh_until = NULL
          WHERE user_id = $1 AND started_at <= $10
        `, values)
        if (updated) return true
        const inserted = await tx.run(`
          INSERT INTO library_feishu_grants
            (user_id, client_id, tenant_key, subject, account_version,
             sealed_tokens, access_expires_at, refresh_expires_at, version, started_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING
        `, values)
        return inserted > 0
      })
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') return false
      throw error
    }
  }

  async function complete(input: { state: string; code?: string }, session: AuthenticatedSession) {
    if (input.state.length !== 43 || !boundedNonce.test(input.state)) return false
    const flow = await consume(input.state, session)
    if (!flow || !input.code || input.code.length > 2_048 || !boundedCode.test(input.code)) return false
    const issuedFrom = Date.now()
    const tokens = await remote.exchangeCode(input.code, flow.code_verifier)
    if (!tokens) return false
    const subject = await remote.subject(tokens.access_token)
    if (!subject) return false
    return bind({ userId: flow.user_id }, flow, session, subject, tokens, issuedFrom)
  }

  async function grantFor(actor: Actor) {
    const [grant] = await database.transaction((tx) => tx.rows<Grant>(`
      SELECT g.subject, g.version, g.sealed_tokens, g.access_expires_at, g.refresh_expires_at
      FROM library_feishu_grants g
      JOIN users u ON u.user_id = g.user_id AND u.active AND u.auth_version = g.account_version
      WHERE g.user_id = $1 AND g.client_id = $2 AND g.tenant_key = $3
    `, grantScope(actor)))
    return grant
  }

  async function refreshGrant(actor: Actor, grant: Grant, refreshToken: string) {
    const leaseId = randomUUID()
    const claim = await database.transaction(async tx => tx.run(`
      UPDATE library_feishu_grants
      SET refresh_lease = $5, refresh_until = $6
      WHERE user_id = $1 AND client_id = $2 AND tenant_key = $3 AND version = $4
        AND refresh_expires_at > clock_timestamp()
        AND EXISTS (
          SELECT 1 FROM users u WHERE u.user_id = library_feishu_grants.user_id
            AND u.active AND u.auth_version = library_feishu_grants.account_version
        )
        AND (refresh_until IS NULL OR refresh_until <= clock_timestamp())
    `, [...grantScope(actor), grant.version, leaseId, await databaseDeadline(tx, 30_000)]))
    if (!claim) {
      const latest = await grantFor(actor)
      if (!latest) return null
      if (latest.access_expires_at.getTime() > Date.now()) return unseal(actor, latest).access
      throw new ServiceError('LIBRARY_FEISHU_UNAVAILABLE', 503)
    }
    const lease = [...grantScope(actor), grant.version, leaseId]
    const leaseCondition = 'user_id = $1 AND client_id = $2 AND tenant_key = $3 AND version = $4 AND refresh_lease = $5'
    try {
      const renewedFrom = Date.now()
      const tokens = await remote.refresh(refreshToken)
      if (!tokens || await remote.subject(tokens.access_token) !== grant.subject) {
        await database.transaction((tx) => tx.run(`DELETE FROM library_feishu_grants WHERE ${leaseCondition}`, lease))
        return null
      }
      const [accessExpires, refreshExpires] = timestamps(tokens, renewedFrom)
      const updated = await database.transaction((tx) => tx.run(`
        UPDATE library_feishu_grants
        SET sealed_tokens = $6, access_expires_at = $7, refresh_expires_at = $8, version = $9,
            refresh_lease = NULL, refresh_until = NULL
        WHERE ${leaseCondition}
      `, [...lease, seal(actor, grant.subject, tokens), accessExpires, refreshExpires, randomUUID()]))
      const current = await grantFor(actor)
      return updated && current?.access_expires_at && current.access_expires_at.getTime() > Date.now()
        ? unseal(actor, current).access : null
    } finally {
      await database.transaction((tx) => tx.run(`
        UPDATE library_feishu_grants SET refresh_lease = NULL, refresh_until = NULL WHERE ${leaseCondition}
      `, lease))
    }
  }

  async function getUserAccessToken(actor: Actor) {
    const grant = await grantFor(actor)
    if (!grant) return null
    const now = Date.now()
    const tokens = unseal(actor, grant)
    if (grant.access_expires_at.getTime() > now + refreshSkewMs) return tokens.access
    if (!tokens.refresh || (grant.refresh_expires_at?.getTime() ?? 0) <= now) {
      return grant.access_expires_at.getTime() > now ? tokens.access : null
    }
    const key = JSON.stringify(grantScope(actor))
    const pending = refreshing.get(key)
    if (pending) return pending
    const rotation = refreshGrant(actor, grant, tokens.refresh).finally(() => refreshing.delete(key))
    refreshing.set(key, rotation)
    return rotation
  }

  return {
    begin, complete, getUserAccessToken,
    async connected(actor: Actor) {
      const grant = await grantFor(actor)
      const now = Date.now()
      return Boolean(grant && Math.max(grant.access_expires_at.getTime(), grant.refresh_expires_at?.getTime() ?? 0) > now)
    },
  }
}

export type FeishuOAuth = ReturnType<typeof createFeishuOAuth>
