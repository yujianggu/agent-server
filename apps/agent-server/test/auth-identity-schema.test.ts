import { expect, test } from 'vitest'
import { auditDatabase } from '../src/adapters/persistence/audit-transaction.js'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'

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
