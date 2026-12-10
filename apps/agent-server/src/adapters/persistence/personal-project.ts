import type { Transaction } from './database.js'
import { requiredRow, type Actor } from './model.js'
import { insertWithIdentity, type IdentityRow } from './generated-identity.js'

export const personalProjectName = '个人聊天'

const selectProject = 'SELECT id FROM projects WHERE workspace_id = $1 AND personal_owner_id = $2'

// The caller verifies the workspace membership or creates it in the same transaction.
export async function ensurePersonalProject(tx: Transaction, actor: Actor): Promise<string> {
  const scope = [actor.workspaceId, actor.userId]
  const [existing] = await tx.rows<IdentityRow>(selectProject, scope)
  if (existing) return String(existing.id)

  const projectId = await insertWithIdentity(tx, `
    INSERT INTO projects (workspace_id, owner_user_id, personal_owner_id, name)
    VALUES ($1, $2, $2, $3) ON CONFLICT (workspace_id, personal_owner_id) DO NOTHING
  `, [...scope, personalProjectName])
  if (projectId === null) {
    // Use a current read after an insert racing with another transaction.
    return String(requiredRow(await tx.rows<IdentityRow>(selectProject + ' FOR SHARE', scope)).id)
  }
  return projectId
}
