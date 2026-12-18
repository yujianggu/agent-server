import type { AdminSkillInstallation } from '@agent-server/protocol'
import type { PackageKind, PackageMetadata } from '../../modules/managed-skills/records.js'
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
  package_version?: string | null
  plugin_skills?: PackageMetadata['pluginSkills'] | null
  installation_metadata?: Partial<PackageMetadata> | null
  version_number: number
  installed_at: Date
}
type PageRow = (InstallationRow | { id: null }) & { total: number | string }

function installationView(row: InstallationRow): AdminSkillInstallation {
  // Read the installed snapshot, including packages that have since been unlisted or updated.
  const packageVersion = row.package_version ?? row.installation_metadata?.packageVersion
  const skills = row.plugin_skills ?? row.installation_metadata?.pluginSkills
  const fields = {
    ...(packageVersion && { packageVersion }), ...(skills && { skillCount: skills.length }),
    id: String(row.id), skillCode: row.skill_code, name: row.skill_name,
    owner: { username: row.username, displayName: row.display_name },
    source: row.source, sourceName: row.source_name, version: row.version_number, installedAt: row.installed_at.toISOString(),
  }
  return row.project_id === null ? { ...fields, scope: 'user', project: null }
    : { ...fields, scope: 'project', project: { id: String(row.project_id), name: row.project_name } }
}

const order = 'installed_at DESC, id DESC'

export class AdminSkillInstallationQueries {
  constructor(private readonly database: Database, private readonly kind: PackageKind = 'skill') {}

  list({ keyword, scope, source, page, pageSize }: ListQuery) {
    return this.database.transaction(async tx => {
      // PostgreSQL takes a key, while MySQL and SQLite accept a JSON path.
      const key = tx.engine === 'postgres' ? '' : '$.'
      const pluginFields = this.kind === 'plugin' ? ', v.package_version, v.plugin_skills, i.installation_metadata' : ''
      const rows = await tx.rows<PageRow>(`
        SELECT installation_page.* FROM (
          WITH installations AS (
            SELECT i.id, i.package_code AS skill_code, i.source, i.version_number, i.installed_at,
              i.project_id, p.name AS project_name, u.username, u.display_name,
              COALESCE(v.name, i.installation_metadata ->> '${key}title', i.package_code) AS skill_name,
              i.installation_metadata ->> '${key}sourceName' AS source_name${pluginFields}
            FROM managed_package_installations i
            LEFT JOIN projects p ON p.id = i.project_id AND p.removed_at IS NULL AND p.personal_owner_id IS NULL
            JOIN users u ON u.user_id = COALESCE(i.user_id, p.owner_user_id)
            LEFT JOIN managed_package_versions v ON v.package_kind = i.package_kind
              AND v.package_id = i.package_id AND v.version_number = i.version_number
            WHERE i.package_kind = $6 AND i.scope_type IN ('user', 'project')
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
      `, [scope ?? null, source ?? null, keyword || null, pageSize, (page - 1) * pageSize, this.kind])
      return { items: rows.flatMap(row => row.id === null ? [] : [installationView(row)]), total: Number(rows[0]!.total) }
    })
  }
}
