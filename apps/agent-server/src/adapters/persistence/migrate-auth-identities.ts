import { identityProviderSchemaStatements, sqliteExternalIdentityStatements } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'

/** Historic bindings are preserved, but only explicitly configured issuers can sign users in. */
export async function migrateAuthIdentities(tx: Transaction, engine: Engine, providerTableExists: boolean) {
  if (engine !== 'mysql' || !providerTableExists) {
    for (const statement of identityProviderSchemaStatements(engine)) await tx.exec(statement)
  }
  // Group on the byte-exact issuer, and derive short, stable provider codes without truncating the issuer.
  const code = engine === 'mysql' ? "CONCAT('migrated-', MIN(i.id))" : "'migrated-' || MIN(i.id)"
  const now = engine === 'postgres' ? "(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')" : 'now()'
  await tx.run(`INSERT INTO auth_identity_providers
    (provider_code, display_name, adapter_type, issuer, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
    SELECT ${code}, ${code}, 'oidc', i.issuer, FALSE, ${now}, ${now}, 'system', 'system'
    FROM external_identities i WHERE NOT EXISTS (SELECT 1 FROM auth_identity_providers p WHERE p.issuer = i.issuer)
    GROUP BY i.issuer`)

  if (engine === 'sqlite') {
    // SQLite needs a rebuild for a new foreign key. Preserve original IDs, user references, and audit values.
    await tx.exec('ALTER TABLE external_identities RENAME TO v56_external_identities')
    for (const statement of sqliteExternalIdentityStatements()) await tx.exec(statement)
    const columns = 'id, issuer, subject, user_id, created_at, updated_at, created_by_user_id, updated_by_user_id'
    await tx.exec(`INSERT INTO external_identities (${columns}) SELECT ${columns} FROM v56_external_identities`)
    await tx.exec('DROP TABLE v56_external_identities')
    return
  }

  if (engine === 'mysql') {
    // MySQL commits ALTER TABLE before the migration marker can be advanced.
    const [installed] = await tx.rows(`SELECT 1 FROM information_schema.referential_constraints
      WHERE constraint_schema = DATABASE() AND table_name = 'external_identities' AND constraint_name = 'external_identities_issuer_fkey'`)
    if (installed) return
  }
  await tx.exec(`ALTER TABLE external_identities ADD CONSTRAINT external_identities_issuer_fkey
    FOREIGN KEY (issuer) REFERENCES auth_identity_providers (issuer)`)
}
