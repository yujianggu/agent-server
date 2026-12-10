import type { Database } from './adapters/persistence/database.js'
import { prepareExistingNamedWorkingDirectory } from './adapters/providers/codex/working-directory.js'
import type { ExecutionScope } from './modules/turns/ports/turn-provider.js'

type ProjectDirectory = {
  workspace_id: string
  user_id: string
  username: string
  project_id: string | number
  user_name: string
  project_name: string
}

function activeProjects(db: Database, cursor: string | number, userId?: string) {
  return db.transaction(tx => tx.rows<ProjectDirectory>(`
    SELECT p.workspace_id, p.owner_user_id AS user_id, u.username, u.display_name AS user_name, p.id AS project_id, p.name AS project_name
    FROM projects p
    JOIN workspace_memberships wm ON (wm.workspace_id, wm.user_id) = (p.workspace_id, p.owner_user_id)
    JOIN users u ON u.user_id = wm.user_id AND u.active
    WHERE wm.active AND p.removed_at IS NULL
      AND p.id > CAST($1 AS BIGINT) ${userId ? 'AND p.owner_user_id = $2' : ''}
    ORDER BY p.id LIMIT 128
  `, userId ? [cursor, userId] : [cursor]))
}

// Run after listening. Only publish entries for pre-existing private working directories.
export async function indexExistingWorkingDirectories(db: Database, root: string, userId: string | undefined,
  signal: AbortSignal, onInvalidDirectory: (scope: Pick<ExecutionScope, 'workspaceId' | 'userId' | 'projectId'>) => void,
  namedRoot?: string) {
  let cursor: string | number = 0
  while (!signal.aborted) {
    const rows = await activeProjects(db, cursor, userId)
    const last = rows.at(-1)
    if (!last) return
    for (const row of rows) {
      if (signal.aborted) return
      const scope = { workspaceId: row.workspace_id, userId: row.user_id, projectId: String(row.project_id) }
      try {
        await prepareExistingNamedWorkingDirectory(root, {
          ...scope, username: row.username, userDisplayName: row.user_name, projectName: row.project_name,
        }, namedRoot)
      } catch {
        onInvalidDirectory(scope)
      }
    }
    cursor = last.project_id
  }
}
