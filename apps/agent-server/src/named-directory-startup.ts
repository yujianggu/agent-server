import type { Database } from './adapters/persistence/database.js'
import { prepareExistingNamedWorkingDirectory } from './adapters/providers/codex/working-directory.js'
import type { ExecutionScope } from './modules/turns/ports/turn-provider.js'

type MemberDirectory = {
  id: string | number
  workspace_id: string
  user_id: string
  project_id: string | null
  user_name: string
  project_name: string | null
}

function activeMembers(db: Database, cursor: string | number, project: boolean, userId?: string) {
  const id = project ? 'pm.id' : 'wm.id'
  return db.transaction(tx => tx.rows<MemberDirectory>(`
    SELECT ${id} AS id, wm.workspace_id, wm.user_id,
      u.display_name AS user_name,
      ${project ? 'p.project_id, p.name AS project_name' : 'NULL AS project_id, NULL AS project_name'}
    FROM workspace_memberships wm
    JOIN users u ON u.user_id = wm.user_id AND u.active
    ${project ? `JOIN project_memberships pm ON pm.workspace_id = wm.workspace_id AND pm.user_id = wm.user_id AND pm.active
    JOIN projects p ON p.workspace_id = pm.workspace_id AND p.project_id = pm.project_id AND p.removed_at IS NULL` : ''}
    WHERE wm.active AND ${id} > $1 ${userId ? 'AND wm.user_id = $2' : ''}
    ORDER BY ${id} LIMIT 128
  `, userId ? [cursor, userId] : [cursor]))
}

// Run after listening. Only publish entries for pre-existing private working directories.
export async function indexExistingWorkingDirectories(db: Database, root: string, userId: string | undefined,
  signal: AbortSignal, onInvalidDirectory: (scope: Pick<ExecutionScope, 'workspaceId' | 'userId' | 'projectId'>) => void,
  namedRoot?: string) {
  for (const project of [false, true]) {
    let cursor: string | number = 0
    while (!signal.aborted) {
      const rows = await activeMembers(db, cursor, project, userId)
      if (!rows.length) break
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
      cursor = rows[rows.length - 1]!.id
    }
  }
}
