import { randomBytes } from 'node:crypto'
import { expect, test } from 'vitest'
import { schemaStatementsV56 } from '../schema/index.mjs'
import { authConfig, configuredIdentityProviders } from '../src/auth-config.js'
import { createDatabaseAccounts } from '../src/adapters/persistence/auth-accounts.js'
import { auditDatabase } from '../src/adapters/persistence/audit-transaction.js'
import type { Transaction } from '../src/adapters/persistence/database.js'
import { migrateAuthIdentities } from '../src/adapters/persistence/migrate-auth-identities.js'
import { initialize, initializeLegacySchemaToV59 } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'

for (const engine of ['postgres', 'sqlite'] as const) {
  test('upgrades v56 bindings in place and enforces identity sources on ' + engine, async t => {
    const db = engine === 'postgres' ? await openPgliteConnection() : await openSqliteConnection(':memory:')
    t.onTestFinished(() => db.close())
    await db.transaction(async tx => {
      await tx.exec(schemaStatementsV56(engine).join('\n'))
      await tx.exec("INSERT INTO users (user_id, display_name) VALUES ('u', 'Member')")
      await tx.exec(`INSERT INTO external_identities (issuer, subject, user_id)
        VALUES ('https://issuer-a', '42', 'u'), ('https://issuer-a', '100', 'u'), ('https://issuer-b', '42', 'u')`)
    })
    const bindings = () => db.transaction(tx => tx.rows('SELECT * FROM external_identities ORDER BY id'))
    const before = await bindings()
    await initializeLegacySchemaToV59(db, engine)
    await initializeLegacySchemaToV59(db, engine)
    expect(await bindings()).toEqual(before)
    expect(await db.transaction(tx => tx.rows(`SELECT provider_code, issuer, enabled, adapter_type, created_by_user_id
      FROM auth_identity_providers ORDER BY issuer`))).toEqual([
      { provider_code: 'migrated-1', issuer: 'https://issuer-a', enabled: false, adapter_type: 'oidc', created_by_user_id: 'system' },
      { provider_code: 'migrated-3', issuer: 'https://issuer-b', enabled: false, adapter_type: 'oidc', created_by_user_id: 'system' },
    ])
    expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
    for (const sql of [
      "INSERT INTO external_identities (issuer, subject, user_id) VALUES ('unknown', 'test', 'u')",
      "UPDATE auth_identity_providers SET issuer = 'changed' WHERE provider_code = 'migrated-1'",
      "UPDATE auth_identity_providers SET provider_code = 'migrated-1' WHERE provider_code = 'migrated-3'",
    ]) await expect(db.transaction(tx => tx.run(sql))).rejects.toThrow()

    const accounts = createDatabaseAccounts(auditDatabase(db))
    const identity = { issuer: 'https://issuer-a', subject: '42' }
    expect(await accounts.resolveExternalIdentity(identity)).toBeNull()
    const config = authConfig({
      AGENT_AUTH_MODE: 'managed', AGENT_PUBLIC_ORIGIN: 'https://app.example',
      AGENT_OIDC_ISSUER: identity.issuer, AGENT_OIDC_CLIENT_ID: 'existing-client',
      AGENT_OIDC_CLIENT_SECRET: randomBytes(32).toString('hex'),
    })
    await accounts.syncIdentityProviders(configuredIdentityProviders(config))
    expect(await accounts.resolveExternalIdentity(identity)).toEqual({ userId: 'u', authVersion: 1 })
    expect(await accounts.resolveExternalIdentity({ issuer: 'https://issuer-b', subject: '42' })).toBeNull()
    expect(await bindings()).toEqual(before)
    await db.transaction(async tx => {
      await tx.run("DELETE FROM external_identities WHERE subject = '42' AND issuer = 'https://issuer-b'")
      await tx.run("INSERT INTO external_identities (issuer, subject, user_id) VALUES ('https://issuer-b', 'another', 'u')")
    })
    expect((await bindings()).at(-1)?.id).not.toEqual(before.at(-1)?.id)
  })
}

test('writes portable PostgreSQL provider audit timestamps in UTC regardless of session time zone', async t => {
  const db = await openPgliteConnection()
  t.onTestFinished(() => db.close())
  await initialize(db, 'postgres')
  await db.transaction(tx => tx.exec("SET TIME ZONE 'Asia/Shanghai'"))
  await auditDatabase(db).transaction(async tx => {
    await tx.run(`INSERT INTO auth_identity_providers (provider_code, display_name, adapter_type, issuer)
      VALUES ('team', 'Team', 'oidc', 'https://team')`)
    await tx.run("UPDATE auth_identity_providers SET enabled = TRUE WHERE provider_code = 'team'")
    const [row] = await tx.rows(`SELECT pg_typeof(created_at)::text AS physical_type,
      abs(extract(epoch FROM (clock_timestamp() - (created_at AT TIME ZONE 'UTC')))) < 60 AS recent_create,
      abs(extract(epoch FROM (clock_timestamp() - (updated_at AT TIME ZONE 'UTC')))) < 60 AS recent_update
      FROM auth_identity_providers`)
    expect(row).toEqual({ physical_type: 'timestamp without time zone', recent_create: true, recent_update: true })
  })
})

test('can retry the MySQL upgrade after either implicit DDL commit', async () => {
  let providerExists = false
  let referenceExists = false
  let backfills = 0
  const tx: Transaction = {
    engine: 'mysql',
    async exec(sql) {
      if (sql.startsWith('CREATE TABLE')) {
        expect(providerExists).toBe(false)
        providerExists = true
      } else {
        expect(sql).toContain('ADD CONSTRAINT external_identities_issuer_fkey')
        expect(referenceExists).toBe(false)
        referenceExists = true
      }
    },
    async run(sql) {
      expect(providerExists).toBe(true)
      expect(sql).toContain('WHERE NOT EXISTS')
      expect(sql).toContain("CONCAT('migrated-', MIN(i.id))")
      backfills++
      if (backfills === 1) throw new Error('interrupted after CREATE')
      return 0
    },
    async rows<T extends Record<string, unknown>>(sql: string) {
      expect(sql).toContain('information_schema.referential_constraints')
      return (referenceExists ? [{}] : []) as T[]
    },
  }
  await expect(migrateAuthIdentities(tx, 'mysql', providerExists)).rejects.toThrow('interrupted after CREATE')
  await migrateAuthIdentities(tx, 'mysql', providerExists)
  await migrateAuthIdentities(tx, 'mysql', providerExists)
  expect(backfills).toBe(3)
  expect(referenceExists).toBe(true)
})

test('fresh SQLite databases never reuse a removed binding ID', async t => {
  const db = await openSqliteConnection(':memory:')
  t.onTestFinished(() => db.close())
  await initialize(db, 'sqlite')
  await auditDatabase(db).transaction(async tx => {
    await tx.run("INSERT INTO users (user_id, display_name) VALUES ('u', 'User')")
    await tx.run(`INSERT INTO auth_identity_providers (provider_code, display_name, adapter_type, issuer)
      VALUES ('example', 'Example', 'oidc', 'https://issuer')`)
    await tx.run("INSERT INTO external_identities (issuer, subject, user_id) VALUES ('https://issuer', 'first', 'u')")
    const [first] = await tx.rows('SELECT id FROM external_identities')
    await tx.run("DELETE FROM external_identities WHERE user_id = 'u'")
    await tx.run("INSERT INTO external_identities (issuer, subject, user_id) VALUES ('https://issuer', 'second', 'u')")
    const [second] = await tx.rows('SELECT id FROM external_identities')
    expect(second?.id).not.toEqual(first?.id)
  })
})
