import type { Transaction } from './database.js'
import { StoreError, type Actor } from './model.js'

// Project creation persists both the directory binding and the owner on the project.
// A legacy project with an absent or conflicting binding must be reconciled before Git writes.
export async function projectSkillStorageOwner(tx: Transaction, workspaceId: string, projectId: string): Promise<string | null> {
  const [row] = await tx.rows<{ owner_user_id: string }>(`
    SELECT p.owner_user_id FROM projects p
    WHERE p.workspace_id = $1 AND p.id = CAST($2 AS BIGINT) AND p.removed_at IS NULL
      AND p.personal_owner_id IS NULL AND p.directory_owner_id = p.owner_user_id
  `, [workspaceId, projectId])
  return row?.owner_user_id ?? null
}

// Call after locking the active project and checking the actor's workspace/project access.
export async function requireProjectSkillStorageOwner(tx: Transaction, actor: Actor, projectId: string): Promise<string> {
  const owner = await projectSkillStorageOwner(tx, actor.workspaceId, projectId)
  if (owner === null) throw new StoreError('PROJECT_SKILL_OWNER_UNRESOLVED', 409)
  if (owner !== actor.userId) throw new StoreError('FORBIDDEN', 403)
  return owner
}
