import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { idSchema } from '@agent-server/protocol'
import { createDatabaseAccounts } from './adapters/persistence/auth-accounts.js'
import { openDatabase, type Database, type Transaction } from './adapters/persistence/database.js'
import { DisplayNameMigrationError } from './adapters/persistence/initialize.js'
import { ensurePersonalProject } from './adapters/persistence/personal-project.js'
import { authConfig, defaultDataDirectory } from './auth-config.js'
import { createSessionAuth } from './auth-runtime.js'

const usage = `Commands:
  workspace-create NAME
  invite EMAIL WORKSPACE_ID [DISPLAY_NAME] [EXISTING_USER_ID]
  password-reset EMAIL
  sso-allow SUBJECT WORKSPACE_ID [DISPLAY_NAME]
  sso-bind USER_ID SUBJECT
  user-disable USER_ID
  user-enable USER_ID
  members WORKSPACE_ID
  member-add WORKSPACE_ID USER_ID
  member-remove WORKSPACE_ID USER_ID
  sessions-revoke USER_ID`

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))

function id(value: string | undefined) {
  return idSchema.parse(value)
}

function text(value: string | undefined, max = 120) {
  const trimmed = value?.trim()
  if (!trimmed || trimmed.length > max || /[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error('Missing or invalid argument')
  return trimmed
}

function subject(value: string | undefined) {
  if (!value || value.length > 255 || !/^[\x20-\x7e]+$/.test(value)) throw new Error('Invalid OIDC subject')
  return value
}

async function ssoOwner(tx: Transaction, issuer: string, sub: string) {
  const [owner] = await tx.rows<{ user_id: string; active: boolean }>(`
    SELECT u.user_id, u.active FROM users u
    JOIN external_identities e ON e.user_id = u.user_id
    WHERE e.issuer = $1 AND e.subject = $2 FOR UPDATE OF u
  `, [issuer, sub])
  return owner
}

async function allowSso(database: Database, issuer: string, sub: string, workspaceId: string, displayName?: string) {
  return database.transaction(async tx => {
    let owner = await ssoOwner(tx, issuer, sub)
    if (!owner) {
      const candidate = randomUUID()
      const created = await tx.run(`
        INSERT INTO users (user_id, display_name) VALUES ($1, $2) ON CONFLICT DO NOTHING
      `, [candidate, displayName ?? `企业用户-${candidate}`])
      if (created) {
        const bound = await tx.run(
          'INSERT INTO external_identities (issuer, subject, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
          [issuer, sub, candidate],
        )
        if (!bound) await tx.run('DELETE FROM users WHERE user_id = $1', [candidate])
      }
      owner = await ssoOwner(tx, issuer, sub)
      if (!created && !owner) throw new Error('The display name is already in use')
    }
    if (!owner?.active) throw new Error('The OIDC identity is unavailable')
    await tx.run(`
      INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ($1, $2)
      ON CONFLICT (workspace_id, user_id) DO UPDATE SET active = true
    `, [workspaceId, owner.user_id])
    await ensurePersonalProject(tx, { workspaceId, userId: owner.user_id })
    return owner.user_id
  })
}

async function main() {
  const [command, first, second, third, fourth] = process.argv.slice(2)
  if (!command || command === '--help') {
    console.log(usage)
    return
  }
  const config = authConfig(process.env)
  if (config.mode !== 'managed' || !config.publicOrigin) throw new Error('Set AGENT_AUTH_MODE=managed and AGENT_PUBLIC_ORIGIN')
  const origin = config.publicOrigin
  const dataDir = resolve(repoRoot, process.env.AGENT_DATA_DIR ?? defaultDataDirectory(config.mode, 'mock'))
  const database = await openDatabase({ databaseUrl: process.env.DATABASE_URL, dataDir })
  const accounts = createDatabaseAccounts(database)
  try {
    switch (command) {
      case 'workspace-create': {
        const workspaceId = randomUUID()
        await database.transaction(tx => tx.run('INSERT INTO workspaces (workspace_id, name) VALUES ($1, $2)', [workspaceId, text(first)]))
        console.log(workspaceId)
        break
      }
      case 'invite': {
        const result = await accounts.createInvite({
          email: text(first, 254), workspaceId: id(second),
          displayName: third ? text(third) : undefined, userId: fourth ? id(fourth) : undefined,
        })
        if (!result) throw new Error('Could not issue the invitation. Check the account, workspace, email and display name.')
        console.log(origin + '/login#invite=' + result.token)
        break
      }
      case 'password-reset': {
        const result = await accounts.createReset(text(first, 254))
        if (!result) throw new Error('Could not issue the password reset')
        console.log(origin + '/login#reset=' + result.token)
        break
      }
      case 'sso-allow':
      case 'sso-bind': {
        if (!config.oidc) throw new Error('Configure the OIDC provider first')
        const issuer = config.oidc.issuerIdentifier
        if (!issuer) throw new Error('Configure the OIDC issuer')
        if (command === 'sso-allow') {
          console.log(await allowSso(database, issuer, subject(first), id(second), third ? text(third) : undefined))
        } else if (!await accounts.bindExternalIdentity({ issuer, userId: id(first), subject: subject(second) })) {
          throw new Error('The OIDC identity could not be bound to this user')
        }
        break
      }
      case 'user-disable':
      case 'user-enable': {
        if (!await accounts.setUserActive(id(first), command === 'user-enable')) throw new Error('Could not update the user')
        break
      }
      case 'members': {
        const members = await database.transaction(tx => tx.rows(`
          SELECT u.user_id AS id, u.display_name AS "displayName", c.email, u.active AND m.active AS active
          FROM workspace_memberships m JOIN users u ON u.user_id = m.user_id
          LEFT JOIN local_credentials c ON c.user_id = u.user_id
          WHERE m.workspace_id = $1 ORDER BY u.display_name, u.user_id
        `, [id(first)]))
        console.log(JSON.stringify(members, null, 2))
        break
      }
      case 'member-add': {
        const workspaceId = id(first)
        const userId = id(second)
        await database.transaction(async tx => {
          const [user] = await tx.rows('SELECT user_id FROM users WHERE user_id = $1 AND active FOR UPDATE', [userId])
          if (!user) throw new Error('Could not add the user to this workspace')
          await tx.run(`
            INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ($1, $2)
            ON CONFLICT (workspace_id, user_id) DO UPDATE SET active = true
          `, [workspaceId, userId])
          await ensurePersonalProject(tx, { workspaceId, userId })
        })
        break
      }
      case 'member-remove': {
        await database.transaction(tx => tx.run(
          'UPDATE workspace_memberships SET active = false WHERE workspace_id = $1 AND user_id = $2', [id(first), id(second)],
        ))
        break
      }
      case 'sessions-revoke': {
        await createSessionAuth(database, process.env).revokeAll(id(first))
        break
      }
      default: throw new Error(usage)
    }
  } finally {
    await database.close()
  }
}

void main().catch(error => {
  const knownError = error instanceof DisplayNameMigrationError || (error instanceof Error && error.constructor === Error)
  const message = knownError ? error.message : 'The supplied arguments or database operation failed'
  console.error(message)
  process.exitCode = 1
})
