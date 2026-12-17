import { createHash, randomUUID } from 'node:crypto'
import type { Transaction } from '../../adapters/persistence/database.js'

// Call only after an effective change, inside the installation transaction.
export async function markSkillChange(tx: Transaction, ownerUserId: string) {
  await tx.run(`
    INSERT INTO user_resource_changes (user_id, resource_type, change_token)
    VALUES ($1, 'skill', $2)
    ON CONFLICT (user_id, resource_type) DO UPDATE SET change_token = EXCLUDED.change_token
  `, [ownerUserId, randomUUID()])
}

// Only pinned system installs participate. Legacy display-only entries have no revision.
export function systemRevision(tx: Transaction) {
  return `installation_metadata ->> '${tx.engine === 'postgres' ? '' : '$.'}revision'`
}

// Derive the same marker for all three checkpoints without creating a row for every
// user or having to backfill new accounts. The final removal restores the user token.
export async function withSystemSkillChanges(tx: Transaction, userToken: string | null, lock = false) {
  const revision = systemRevision(tx)
  const rows = await tx.rows<{ revision: string }>(`
    SELECT ${revision} AS revision FROM managed_skill_installations
    WHERE scope_type='system' AND ${revision} IS NOT NULL
    ORDER BY skill_code ${lock ? 'FOR SHARE' : ''}
  `)
  if (!rows.length) return userToken
  const revisions = rows.map(row => row.revision)
  return createHash('sha256').update(JSON.stringify([userToken, revisions])).digest('hex')
}

export async function currentSkillToken(tx: Transaction, userId: string, lock = false) {
  const [row] = await tx.rows<{ change_token: string }>(`
    SELECT change_token FROM user_resource_changes
    WHERE user_id=$1 AND resource_type='skill' ${lock ? 'FOR UPDATE' : ''}
  `, [userId])
  return withSystemSkillChanges(tx, row?.change_token ?? null, lock)
}
