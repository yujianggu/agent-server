import type { AdminSkillInstallation } from '@agent-server/protocol'
import type { Database } from './database.js'

type ListQuery = {
  keyword: string
  scope?: AdminSkillInstallation['scope']
  source?: AdminSkillInstallation['source']
  page: number
  pageSize: number
}
type InstallationRow = {
  id: number | string
  skill_code: string
  skill_name: string
  username: string
  display_name: string
  project_id: number | string | null
  project_name: string
  source: AdminSkillInstallation['source']
  source_name: string | null
  version_number: number
  installed_at: Date
}
type PageRow = (InstallationRow | { id: null }) & { total: number | string }

function installationView(row: InstallationRow): AdminSkillInstallation {
  const fields = {
    id: String(row.id), skillCode: row.skill_code, name: row.skill_name,
    owner: { username: row.username, displayName: row.display_name },
    source: row.source, sourceName: row.source_name, version: row.version_number, installedAt: row.installed_at.toISOString(),
  }
  return row.project_id === null ? { ...fields, scope: 'user', project: null }
    : { ...fields, scope: 'project', project: { id: String(row.project_id), name: row.project_name } }
}

const order = 'installed_at DESC, id DESC'

export class AdminSkillInstallationQueries {
  constructor(private readonly database: Database) {}

  list({ keyword, scope, source, page, pageSize }: ListQuery) {
    return this.database.transaction(async tx => {
      // PostgreSQL takes a key, while MySQL and SQLite accept a JSON path.
      const key = tx.engine === 'postgres' ? '' : '$.'
      const rows = await tx.rows<PageRow>(`
        SELECT installation_page.* FROM (
          WITH installations AS (
            SELECT i.id, i.skill_code, i.source, i.version_number, i.installed_at,
              i.project_id, p.name AS project_name, u.username, u.display_name,
              COALESCE(v.name, i.installation_metadata ->> '${key}title', i.skill_code) AS skill_name,
              i.installation_metadata ->> '${key}sourceName' AS source_name
            FROM managed_skill_installations i
            LEFT JOIN projects p ON p.id = i.project_id AND p.removed_at IS NULL AND p.personal_owner_id IS NULL
            JOIN users u ON u.user_id = COALESCE(i.user_id, p.owner_user_id)
            LEFT JOIN managed_skill_installable_versions v ON v.skill_id = i.skill_id AND v.version_number = i.version_number
            WHERE i.scope_type IN ('user', 'project')
              AND ($1::text IS NULL OR i.scope_type = $1)
              AND ($2::text IS NULL OR i.source = $2)
          ), filtered AS (
            SELECT * FROM installations WHERE $3::text IS NULL
              OR strpos(lower(username), lower($3)) > 0 OR strpos(lower(display_name), lower($3)) > 0
              OR strpos(lower(skill_code), lower($3)) > 0 OR strpos(lower(skill_name), lower($3)) > 0
              OR strpos(lower(project_name), lower($3)) > 0
          ), selected AS (
            SELECT * FROM filtered ORDER BY ${order} LIMIT $4 OFFSET $5
          )
          SELECT selected.*, totals.total FROM (SELECT COUNT(*) AS total FROM filtered) AS totals
          LEFT JOIN selected ON TRUE
        ) AS installation_page ORDER BY ${order}
      `, [scope ?? null, source ?? null, keyword || null, pageSize, (page - 1) * pageSize])
      return { items: rows.flatMap(row => row.id === null ? [] : [installationView(row)]), total: Number(rows[0]!.total) }
    })
  }
}
