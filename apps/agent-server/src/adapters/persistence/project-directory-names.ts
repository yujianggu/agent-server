import { caseFold } from 'unicode-case-folding'
import type { Transaction } from './database.js'
import { requestPayloadHash } from './idempotency.js'

export function projectDirectoryKey(name: string): string {
  return caseFold(name.trim().normalize('NFD')).normalize('NFC')
}

export async function lockProjectNames(tx: Transaction, ownerId: string): Promise<void> {
  await tx.rows("SELECT pg_advisory_xact_lock(hashtext('project-directory-names'), hashtext($1))", [ownerId])
}

export async function reserveLegacyDuplicate(tx: Transaction, ownerId: string, releasedKey: string): Promise<void> {
  const candidates = await tx.rows<{ workspace_id: string; id: string; name: string }>(`
    SELECT workspace_id, id, name FROM projects
    WHERE directory_owner_id = $1 AND directory_name_key IS NULL AND removed_at IS NULL
    ORDER BY created_at NULLS FIRST, workspace_id, id
  `, [ownerId])
  const remaining = candidates.find(project => projectDirectoryKey(project.name) === releasedKey)
  if (remaining) await tx.rows(`
    UPDATE projects SET directory_name_key = $3 WHERE workspace_id = $1 AND id = $2
  `, [remaining.workspace_id, remaining.id, releasedKey])
}

export const projectDirectoryNamesSchema = `
  ALTER TABLE projects ADD COLUMN directory_owner_id text REFERENCES users(id),
    ADD COLUMN directory_name_key text COLLATE "C",
    ADD UNIQUE (directory_owner_id, directory_name_key)
`

type OwnedProject = {
  workspace_id: string; id: string; name: string; user_id: string; description: string; icon: string | null
}

export async function migrateProjectDirectoryNames(tx: Transaction) {
  await tx.exec(`
    LOCK TABLE projects IN SHARE ROW EXCLUSIVE MODE;
    UPDATE projects SET directory_name_key = NULL WHERE directory_name_key IS NOT NULL
  `)
  const owned = await tx.rows<OwnedProject>(`
    SELECT p.workspace_id, p.id, p.name, p.description, p.icon, m.user_id FROM projects p
    JOIN project_memberships m ON (m.workspace_id, m.project_id) = (p.workspace_id, p.id)
    WHERE m.role = 'owner'
    ORDER BY p.created_at NULLS FIRST, p.workspace_id, p.id
  `)
  // Keep every legacy project and reserve each existing name once under its creator.
  const reserved = new Set<string>()
  for (const project of owned) {
    const key = projectDirectoryKey(project.name)
    const reservation = JSON.stringify([project.user_id, key])
    await tx.rows(`
      UPDATE projects SET directory_owner_id = $3, directory_name_key = $4 WHERE workspace_id = $1 AND id = $2
    `, [project.workspace_id, project.id, project.user_id, reserved.has(reservation) ? null : key])
    reserved.add(reservation)
    await migrateProjectCreateReceipt(tx, project)
  }
}

async function migrateProjectCreateReceipt(tx: Transaction, project: OwnedProject) {
  const { name, icon, description } = project
  const normalizedName = name.normalize('NFC')
  if (normalizedName === name || icon === null) return
  // Upgrade only a receipt that still exactly matches the original successful request.
  await tx.rows(`
    UPDATE idempotency_requests SET payload_hash = $5
    WHERE workspace_id = $1 AND scope_id = $1 AND user_id = $2 AND operation = 'create-project'
      AND result->>'projectId' = $3 AND payload_hash = $4
  `, [project.workspace_id, project.user_id, project.id, requestPayloadHash({ name, icon, description }),
    requestPayloadHash({ name: normalizedName, icon, description })])
}
