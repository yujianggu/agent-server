import { randomUUID } from 'node:crypto'
import type { Transaction } from '../../adapters/persistence/database.js'
import type { PackageKind } from './records.js'

export const systemResourceOwner = '_system'
export const systemSkillOwner = systemResourceOwner

// The reserved key has no user account. Ordinary markers retain their user FK.
async function writeResourceChange(tx: Transaction, key: string, owner: string | null, kind: PackageKind) {
  await tx.run(`
    INSERT INTO user_resource_changes (user_id, owner_user_id, resource_type, change_token)
    VALUES ($1, $2, $3, $4)
    ON CONFLICT (user_id, resource_type) DO UPDATE SET change_token = EXCLUDED.change_token
  `, [key, owner, kind, randomUUID()])
}

export function markResourceChange(tx: Transaction, ownerUserId: string, kind: PackageKind) {
  return writeResourceChange(tx, ownerUserId, ownerUserId, kind)
}

export function markSystemResourceChange(tx: Transaction, kind: PackageKind) {
  return writeResourceChange(tx, systemResourceOwner, null, kind)
}

export async function currentResourceToken(tx: Transaction, userId: string, kind: PackageKind, lock = false) {
  const [row] = await tx.rows<{ change_token: string }>(`
    SELECT change_token FROM user_resource_changes
    WHERE user_id=$1 AND resource_type=$2 ${lock ? 'FOR UPDATE' : ''}
  `, [userId, kind])
  return row?.change_token ?? null
}

export function markSkillChange(tx: Transaction, ownerUserId: string) {
  return markResourceChange(tx, ownerUserId, 'skill')
}

export function markSystemSkillChange(tx: Transaction) {
  return markSystemResourceChange(tx, 'skill')
}

export function currentSkillToken(tx: Transaction, userId: string, lock = false) {
  return currentResourceToken(tx, userId, 'skill', lock)
}

export function systemRevision(tx: Transaction) {
  return `installation_metadata ->> '${tx.engine === 'postgres' ? '' : '$.'}revision'`
}
