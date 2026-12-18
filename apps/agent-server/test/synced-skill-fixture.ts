import { createHash } from 'node:crypto'
import { sourceHash } from '../src/modules/managed-skills/skill-source-digest.js'
import type { GitSkillFiles } from '../src/modules/managed-skills/git-repository.js'
import type { Transaction } from '../src/adapters/persistence/database.js'

// Simulate a committed internal sync, keeping the upstream revision distinct from the install pin.
export async function publishInternalVersion(tx: Transaction, id: string, commit: string, version: number, content: string | GitSkillFiles = commit) {
  await tx.run(`UPDATE market_items SET version_number=$2, market_commit=$3, content_hash=$4,
    upstream_commit=$5, sync_managed=TRUE WHERE id=CAST($1 AS BIGINT)`,
  [id, version, commit, typeof content === 'string' ? createHash('sha256').update(content).digest('hex') : sourceHash(content), 'e'.repeat(40)])
}

// Retry immediately in the selected queue, without touching another kind's leases.
export function makePendingInstallsDue(tx: Transaction, kind: 'skill' | 'plugin') {
  return tx.run(`UPDATE package_install_git_operations SET next_attempt_at=$1
    WHERE package_kind=$2 AND status='pending'`, [new Date(0), kind])
}
