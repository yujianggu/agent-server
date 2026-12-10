import type { IdentityProviderConfig } from '../../modules/auth/accounts.js'
import { IdentityProviderConfigurationError } from '../../modules/auth/identity-provider-error.js'
import type { Transaction } from './database.js'

type StoredProvider = { issuer: string; provider_code: string; enabled: boolean }

export async function syncIdentityProviders(tx: Transaction, providers: readonly IdentityProviderConfig[], disableMissing: boolean) {
  // Serialize startup even while the provider table is empty.
  await tx.rows('SELECT id FROM schema_migrations ORDER BY id LIMIT 1 FOR UPDATE')
  const existing = await tx.rows<StoredProvider>(
    'SELECT issuer, provider_code, enabled FROM auth_identity_providers ORDER BY id FOR UPDATE')
  const byIssuer = new Map(existing.map(row => [row.issuer, row]))
  const byCode = new Map(existing.map(row => [row.provider_code, row]))
  const wanted = new Set(providers.map(provider => provider.issuer))
  if (wanted.size !== providers.length || new Set(providers.map(p => p.providerCode)).size !== providers.length) {
    throw new IdentityProviderConfigurationError('Duplicate identity provider code or issuer')
  }
  for (const { issuer, providerCode, displayName, adapterType } of providers) {
    const registered = byCode.get(providerCode)
    if (registered && registered.issuer !== issuer) {
      throw new IdentityProviderConfigurationError('The issuer for a registered provider code cannot change')
    }
    const row = byIssuer.get(issuer)
    if (!row) {
      await tx.run(`
        INSERT INTO auth_identity_providers (issuer, provider_code, display_name, adapter_type, enabled)
        VALUES ($1, $2, $3, $4, true)
      `, [issuer, providerCode, displayName, adapterType])
    } else {
      if (!/^migrated-[0-9]+$/.test(row.provider_code)) {
        if (row.provider_code !== providerCode) {
          throw new IdentityProviderConfigurationError('The identity provider code for an existing issuer cannot change')
        }
        if (!disableMissing) {
          if (!row.enabled) throw new IdentityProviderConfigurationError('Restore the identity provider in the service configuration first')
          continue
        }
      }
      await tx.run(`
        UPDATE auth_identity_providers SET provider_code = $2, display_name = $3, adapter_type = $4, enabled = true
        WHERE issuer = $1
      `, [issuer, providerCode, displayName, adapterType])
    }
  }

  if (!disableMissing) return
  const removed = existing.filter(row => row.enabled && !wanted.has(row.issuer))
  for (const row of removed) {
    await tx.run('UPDATE auth_identity_providers SET enabled = false WHERE issuer = $1', [row.issuer])
  }
  // Check after applying the entire batch, so two removed channels cannot count
  // as one another's fallback. Throwing rolls back all registry changes.
  for (const row of removed) {
    const [stranded] = await tx.rows(`
      SELECT 1 FROM external_identities i JOIN users u ON u.user_id = i.user_id
      WHERE i.issuer = $1 AND u.active
        AND NOT EXISTS (SELECT 1 FROM local_credentials c WHERE c.user_id = u.user_id AND c.verified_at IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM external_identities other JOIN auth_identity_providers p ON p.issuer = other.issuer
          WHERE other.user_id = u.user_id AND p.enabled
        ) LIMIT 1
    `, [row.issuer])
    if (stranded) {
      throw new IdentityProviderConfigurationError(
        'Restore the removed identity provider in the service configuration. Give affected accounts another login method before removing it.',
      )
    }
  }
}
