import type { Database } from './adapters/persistence/database.js'
import { prepareExistingNamedWorkingDirectory } from './adapters/providers/codex/working-directory.js'
import type { ExecutionScope } from './modules/turns/ports/turn-provider.js'

type MemberDirectory = {
  id: string | number
  workspace_id: string
  user_id: string
  project_id: string
  user_name: string
  project_name: string
}

function activeMembers(db: Database, cursor: string | number, userId?: string) {
  return db.transaction(tx => tx.rows<MemberDirectory>(`
    SELECT pm.id, wm.workspace_id, wm.user_id, u.display_name AS user_name, p.project_id, p.name AS project_name
    FROM project_memberships pm
    JOIN workspace_memberships wm ON wm.workspace_id = pm.workspace_id AND wm.user_id = pm.user_id
    JOIN users u ON u.user_id = wm.user_id AND u.active
    JOIN projects p ON p.workspace_id = pm.workspace_id AND p.project_id = pm.project_id
    WHERE wm.active AND pm.active AND p.removed_at IS NULL
      AND (p.personal_owner_id IS NULL OR p.personal_owner_id = pm.user_id)
      AND pm.id > $1 ${userId ? 'AND wm.user_id = $2' : ''}
    ORDER BY pm.id LIMIT 128
  `, userId ? [cursor, userId] : [cursor]))
}

// Run after listening. Only publish entries for pre-existing private working directories.
export async function indexExistingWorkingDirectories(db: Database, root: string, userId: string | undefined,
  signal: AbortSignal, onInvalidDirectory: (scope: Pick<ExecutionScope, 'workspaceId' | 'userId' | 'projectId'>) => void,
  namedRoot?: string) {
  let cursor: string | number = 0
  while (!signal.aborted) {
    const rows = await activeMembers(db, cursor, userId)
    const last = rows.at(-1)
    if (!last) return
    for (const row of rows) {
      if (signal.aborted) return
      const scope = { workspaceId: row.workspace_id, userId: row.user_id, projectId: row.project_id }
      try {
        await prepareExistingNamedWorkingDirectory(root, {
          ...scope, names: { user: row.user_name, project: row.project_name },
        }, namedRoot)
      } catch {
        onInvalidDirectory(scope)
      }
    }
    cursor = last.id
  }
}
