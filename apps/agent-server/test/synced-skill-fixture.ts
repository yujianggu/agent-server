import { createHash } from 'node:crypto'
import type { Transaction } from '../src/adapters/persistence/database.js'

// Simulate a committed internal sync, keeping the upstream revision distinct from the install pin.
export async function publishInternalVersion(tx: Transaction, id: string, commit: string, version: number, content = commit) {
  await tx.run(`UPDATE market_items SET version_number=$2, market_commit=$3, content_hash=$4,
    upstream_commit=$5, sync_managed=TRUE WHERE id=CAST($1 AS BIGINT)`,
  [id, version, commit, createHash('sha256').update(content).digest('hex'), 'e'.repeat(40)])
}
