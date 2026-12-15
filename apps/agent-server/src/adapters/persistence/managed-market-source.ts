import { createMarketSourceSchema, type MarketGitCredential, type MarketKind, type RepositoryMarketSource } from '@agent-server/protocol'
import { z } from 'zod'
import { ServiceError } from '../../service-error.js'
import { openMarketCredential } from './market-credentials.js'
import type { Database, Transaction } from './database.js'

const { gitProvider, repoUrl } = createMarketSourceSchema.shape
const bindingSchema = z.strictObject({ gitProvider, repoUrl })
type Binding = Pick<RepositoryMarketSource, 'gitProvider' | 'repoUrl'> & { credential: MarketGitCredential }
type OfficialSourceRow = {
  source_code: string
  git_provider: string | null
  repo_url: string | null
  enabled: boolean
  git_credential_ciphertext: string | null
}

export async function managedMarketSourceInTransaction(tx: Transaction, kind: MarketKind): Promise<Binding> {
  const [row] = await tx.rows<OfficialSourceRow>(`
    SELECT source_code, git_provider, repo_url, enabled, git_credential_ciphertext
    FROM market_sources WHERE source_type = 'official' AND kind = $1 FOR SHARE
  `, [kind])
  if (row && !row.enabled) throw new ServiceError('MARKET_OFFICIAL_SOURCE_DISABLED', 409)
  // Imported and legacy rows can lack the required HTTPS repository fields.
  const binding = bindingSchema.safeParse({ gitProvider: row?.git_provider, repoUrl: row?.repo_url })
  if (!row || !binding.success) throw new ServiceError('MARKET_OFFICIAL_SOURCE_UNCONFIGURED', 409)
  const identity = { sourceCode: row.source_code, kind, ...binding.data }
  return { ...binding.data, credential: openMarketCredential(identity, row.git_credential_ciphertext) }
}

export function managedMarketSource(database: Database, kind: MarketKind): Promise<Binding> {
  return database.transaction(tx => managedMarketSourceInTransaction(tx, kind))
}
