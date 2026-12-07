import { randomUUID } from 'node:crypto'
import type { Transaction } from './database.js'
import { requiredRow, type Actor } from './model.js'

export const personalProjectName = '个人聊天'

const selectProject = 'SELECT project_id FROM projects WHERE workspace_id = $1 AND personal_owner_id = $2'

// The caller verifies the workspace membership or creates it in the same transaction.
export async function ensurePersonalProject(tx: Transaction, actor: Actor): Promise<string> {
  const scope = [actor.workspaceId, actor.userId]
  const [existing] = await tx.rows<{ project_id: string }>(selectProject, scope)
  if (existing) return existing.project_id

  const projectId = randomUUID()
  const inserted = await tx.run(`
    INSERT INTO projects (workspace_id, personal_owner_id, project_id, name)
    VALUES ($1, $2, $3, $4) ON CONFLICT (workspace_id, personal_owner_id) DO NOTHING
  `, [...scope, projectId, personalProjectName])
  if (!inserted) {
    // Use a current read after an insert racing with another transaction.
    return requiredRow(await tx.rows<{ project_id: string }>(selectProject + ' FOR SHARE', scope)).project_id
  }
  await tx.run(`
    INSERT INTO project_memberships (workspace_id, user_id, project_id, role) VALUES ($1, $2, $3, 'owner')
  `, [...scope, projectId])
  return projectId
}
