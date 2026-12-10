import type { AdminProject, AdminProjectStatus } from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import type { Database } from './database.js'

type ListQuery = { keyword: string; status: AdminProjectStatus; page: number; pageSize: number }
type ProjectRow = {
  id: number | string
  name: string
  owner_display_name: string | null
  owner_username: string | null
  created_at: Date | null
  removed_at: Date | null
}
type PageRow = (ProjectRow | { id: null }) & { total: number | string }

const projectFields = 'p.id, p.name, u.display_name AS owner_display_name, u.username AS owner_username, p.created_at, p.removed_at'
const scopedProjects = `
  FROM projects p
  JOIN users u ON u.user_id = p.owner_user_id
  WHERE p.workspace_id = $1 AND p.personal_owner_id IS NULL
`
const projectOrder = '(created_at IS NULL), created_at DESC, id DESC'

function projectView(row: ProjectRow): AdminProject {
  return {
    id: String(row.id),
    name: row.name,
    owner: row.owner_display_name === null || row.owner_username === null
      ? null : { displayName: row.owner_display_name, username: row.owner_username },
    createdAt: row.created_at?.toISOString() ?? null,
    removedAt: row.removed_at?.toISOString() ?? null,
  }
}

export class AdminProjectQueries {
  constructor(private readonly database: Database) {}

  list(actor: Actor, { keyword, status, page, pageSize }: ListQuery) {
    return this.database.transaction(async tx => {
      // Count and page must see the same workspace snapshot, even on an empty page.
      const rows = await tx.rows<PageRow>(`
        SELECT project_page.* FROM (
          WITH filtered AS (
            SELECT ${projectFields} ${scopedProjects}
              AND ($2::text = 'all' OR ($2 = 'active' AND p.removed_at IS NULL) OR ($2 = 'removed' AND p.removed_at IS NOT NULL))
              AND ($3::text IS NULL OR strpos(lower(p.name), lower($3)) > 0
                OR strpos(lower(u.display_name), lower($3)) > 0 OR strpos(lower(u.username), lower($3)) > 0)
          ),
          selected AS (
            SELECT * FROM filtered ORDER BY ${projectOrder} LIMIT $4 OFFSET $5
          )
          SELECT selected.*, totals.total
          FROM (SELECT COUNT(*) AS total FROM filtered) AS totals
          LEFT JOIN selected ON TRUE
        ) AS project_page
        ORDER BY ${projectOrder}
      `, [actor.workspaceId, status, keyword || null, pageSize, (page - 1) * pageSize])
      return { items: rows.flatMap(row => row.id === null ? [] : [projectView(row)]), total: Number(rows[0]!.total) }
    })
  }

  detail(actor: Actor, id: string) {
    return this.database.transaction(async tx => {
      const idType = tx.engine === 'mysql' ? 'SIGNED' : 'BIGINT'
      const [row] = await tx.rows<ProjectRow>(`SELECT ${projectFields} ${scopedProjects} AND p.id = CAST($2 AS ${idType})`,
        [actor.workspaceId, id])
      if (!row) throw new ServiceError('NOT_FOUND', 404)
      return projectView(row)
    })
  }
}
