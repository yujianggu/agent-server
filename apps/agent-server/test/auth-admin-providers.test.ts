import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { createDatabaseAccounts } from '../src/adapters/persistence/auth-accounts.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { runAuthAdmin } from '../src/auth-admin.js'

const execute = promisify(execFile)
const admin = fileURLToPath(new URL('../src/auth-admin.ts', import.meta.url))

it('provisions the same subject at two issuers as distinct accounts and supports explicit cross-channel binding', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'auth-admin-providers-'))
  const env = {
    PATH: process.env.PATH, AGENT_DATA_DIR: dataDir, AGENT_AUTH_MODE: 'managed',
    AGENT_PUBLIC_ORIGIN: 'https://platform.example', AGENT_OIDC_ISSUER: 'https://staff.example',
    AGENT_OIDC_CLIENT_ID: 'staff-client', AGENT_OIDC_CLIENT_SECRET: 'fixture',
    AGENT_OIDC_PROVIDERS_JSON: JSON.stringify([{ providerCode: 'partner', displayName: '合作伙伴',
      issuer: 'https://partner.example', clientId: 'partner-client', clientSecretEnv: 'PARTNER_SECRET' }]),
    PARTNER_SECRET: 'fixture',
  }
  async function run(...args: string[]) {
    const output: string[] = []
    await runAuthAdmin(args, env, message => output.push(message))
    return output.join('\n')
  }
  try {
    const staff = await run('sso-allow', '42', '员工')
    const partner = await run('sso-allow', '--provider', 'partner', '42', '合作方')
    expect(partner).not.toBe(staff)
    await run('sso-bind', '--provider', 'partner', staff, 'another-id')
    await expect(execute(process.execPath, ['--import', 'tsx', admin, 'sso-bind', '--provider', 'unknown', staff, 'another-id'], { env }))
      .rejects.toThrow(/Specify a configured identity provider/)
    await run('user-disable', partner)
    expect(JSON.parse(await run('users'))).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: staff, active: true }), expect.objectContaining({ id: partner, active: false }),
    ]))
    await run('user-enable', partner)
    await run('user-set-role', staff, 'admin')
    await expect(run('user-set-role', staff, 'member')).rejects.toThrow()
    await expect(run('user-disable', staff)).rejects.toThrow()
    await expect(run('user-set-role', partner, 'owner')).rejects.toThrow()
    expect(JSON.parse(await run('users'))).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: staff, platformRole: 'admin', lastLoginAt: null, username: expect.any(String) }),
      expect.objectContaining({ id: partner, platformRole: 'member' }),
    ]))
    const invitation = new URL(await run('invite', 'staff@example.test', '员工', staff))
    expect(invitation.origin + invitation.pathname).toBe('https://platform.example/login')
    const token = new URLSearchParams(invitation.hash.slice(1)).get('invite')
    expect(token).toMatch(/^[\w-]{43}$/)
    const db = await openDatabase({ dataDir })
    try {
      expect(await createDatabaseAccounts(db).acceptInvite(token!, 'example test passphrase')).toEqual({ userId: staff })
      await db.transaction(tx => tx.run('UPDATE users SET last_login_at = $1 WHERE user_id = $2', ['2026-01-02 03:04:05.006', staff]))
      expect(await db.transaction(tx => tx.rows('SELECT issuer, subject, user_id FROM external_identities ORDER BY issuer, subject'))).toEqual([
        { issuer: 'https://partner.example', subject: '42', user_id: partner },
        { issuer: 'https://partner.example', subject: 'another-id', user_id: staff },
        { issuer: 'https://staff.example', subject: '42', user_id: staff },
      ])
    } finally {
      await db.close()
    }
    expect(JSON.parse(await run('users'))).toContainEqual(expect.objectContaining({
      id: staff, lastLoginAt: '2026-01-02T03:04:05.006Z',
    }))
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
}, 90_000)
