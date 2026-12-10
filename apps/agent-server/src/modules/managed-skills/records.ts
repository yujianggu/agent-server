import { managedSkillIdSchema } from '@agent-server/protocol'
import type { ManagedSkill, ManagedSkillInstallation, ManagedSkillPublication, ManagedSkillVersion } from '@agent-server/protocol'
import type { Transaction } from '../../adapters/persistence/database.js'
import { directoryNameKey } from '../../adapters/persistence/directory-names.js'
import { ServiceError } from '../../service-error.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import { sharedDraftBranch } from './draft-branch.js'
import { legacySpacePath, managedSkillMarketPath } from './draft-spaces.js'

export type OwnedSkill = ManagedSkill & { draftBranch: string; draftPath: string; legacyDraftPath?: string; marketPath: string }
export type PackageKind = 'skill' | 'plugin'
export type PackageMetadata = { packageVersion: string; packageDigest: string }
type PackageRow = { package_version?: string; package_digest?: string }

type MetadataRow = { name: string; summary: string; icon: NonNullable<ManagedSkill['icon']> | null }
export type SkillRow = MetadataRow & { skill_id: string; workspace_id: string; owner_user_id: string;
  user_path: string; author_name: string }
export type InstallableVersionRow = MetadataRow & { version_number: number; draft_commit: string; scenario: string;
  trial_result: string; confirmed_at: Date; first_installed_at?: Date | null } & PackageRow
export type MarketPublicationRow = { request_id: string; version_number: number; market_commit: string;
  category: string; category_id?: string; category_name?: string; published_at: Date } & PackageRow
type MarketListingStateRow = MarketPublicationRow & { enabled: boolean }
export type MarketRow = MetadataRow & MarketListingStateRow & { skill_id: string; author_name: string }
export type InstallationRow = MetadataRow & { project_id?: number | string | null; skill_id: string; version_number: number; author_name: string;
  source_commit: string; source: 'mine' | 'market'; installed_at: Date } & PackageRow

// The repository interpolates only these fixed identifiers, never caller input.
export const packageTables = {
  skill: {
    items: 'managed_skills', id: 'skill_id',
    installableVersions: 'managed_skill_installable_versions',
    marketPublications: 'managed_skill_market_publications',
    marketListings: 'market_items',
    installations: 'managed_skill_installations',
  },
  plugin: {
    items: 'managed_plugins', id: 'plugin_id',
    installableVersions: 'managed_plugin_versions',
    marketPublications: 'managed_plugin_releases',
    marketListings: 'managed_plugin_listings',
    installations: 'managed_plugin_installations',
  },
} as const

function metadata(row: MetadataRow): Pick<ManagedSkill, 'name' | 'summary' | 'icon'> {
  return { name: row.name, summary: row.summary, ...(row.icon === null ? {} : { icon: row.icon }) }
}

export function skillView(row: MetadataRow & { skill_id: string; author_name: string }): ManagedSkill {
  return { id: row.skill_id, ...metadata(row), ...(row.author_name ? { authorName: row.author_name } : {}) }
}

export function managedPluginMarketPath(workspaceId: string, id: string): string {
  return managedSkillMarketPath(workspaceId, id).replace(/^skills\//, 'plugins/')
}

export function ownedView(row: SkillRow, kind: PackageKind): OwnedSkill {
  if (kind === 'plugin') {
    const userPath = row.user_path.replace(/^skills\//, 'plugins/')
    return { ...skillView(row), draftBranch: sharedDraftBranch, draftPath: `${userPath}/${row.skill_id}`,
      marketPath: managedPluginMarketPath(row.workspace_id, row.skill_id) }
  }
  return { ...skillView(row), draftBranch: sharedDraftBranch, draftPath: `${row.user_path}/${row.skill_id}`,
    legacyDraftPath: `${legacySpacePath(row.workspace_id, row.owner_user_id)}/${row.skill_id}`,
    marketPath: managedSkillMarketPath(row.workspace_id, row.skill_id) }
}

function packageView(row: PackageRow): Partial<PackageMetadata> {
  return row.package_version && row.package_digest ? { packageVersion: row.package_version, packageDigest: row.package_digest } : {}
}

export function installableVersionView(row: InstallableVersionRow): ManagedSkillVersion & Partial<PackageMetadata> {
  return { ...metadata(row), version: row.version_number, commit: row.draft_commit,
    scenario: row.scenario, result: row.trial_result, createdAt: row.confirmed_at.toISOString(),
    ...(row.first_installed_at ? { firstInstalledAt: row.first_installed_at.toISOString() } : {}), ...packageView(row) }
}

export function marketPublicationView(row: MarketListingStateRow): ManagedSkillPublication & Partial<PackageMetadata> {
  return { version: row.version_number, commit: row.market_commit, category: row.category_name ?? row.category,
    ...(row.category_id ? { categoryId: row.category_id } : {}),
    status: row.enabled ? 'published' : 'unlisted', publishedAt: row.published_at.toISOString(), ...packageView(row) }
}

export function installationView(row: InstallationRow): ManagedSkillInstallation & Partial<PackageMetadata> {
  return { skill: skillView(row), version: row.version_number, source: row.source, ...(row.project_id == null ? {} : { projectId: String(row.project_id) }),
    commit: row.source_commit, installedAt: row.installed_at.toISOString(), ...packageView(row) }
}

export function packageRecords(kind: PackageKind) {
  const { items, installableVersions, marketPublications, marketListings, installations, id: key } = packageTables[kind]
  const packageSelect = kind === 'plugin' ? ', v.package_version, v.package_digest' : ''
  const categoryJoin = kind === 'skill' ? 'JOIN skill_market_categories c ON c.category_id = r.category_id' : ''
  const categorySelect = kind === 'skill' ? ', c.name AS category_name' : ''
  const categoryName = kind === 'skill' ? 'c.name' : 'r.category'
  const categoryNameKey = kind === 'skill' ? 'c.name_key' : 'r.category_key'
  const installableVersionJoin = (alias: 'r' | 'i') => `JOIN ${installableVersions} v ON (v.${key}, v.version_number) = (${alias}.${key}, ${alias}.version_number)`
  const installationFields = `i.*, i.${key} AS skill_id, v.name, v.summary, v.icon, u.display_name AS author_name${packageSelect}`
  const installationFrom = `FROM ${installations} i ${installableVersionJoin('i')}
    JOIN ${items} s ON s.${key} = i.${key} JOIN users u ON u.user_id = s.owner_user_id`
  const listingEnabled = kind === 'skill' ? "(l.status = 'published')" : 'l.enabled'
  const officialSkill = kind === 'skill' ? " AND l.kind = 'skill' AND l.source_type = 'official'" : ''
  const marketListingStateJoin = `FROM ${marketListings} l JOIN ${marketPublications} r ON (r.${key}, r.request_id) = (l.${key}, l.request_id)${officialSkill} ${categoryJoin}`
  const marketFrom = `${marketListingStateJoin} ${installableVersionJoin('r')}
    JOIN ${items} s ON s.${key} = l.${key} JOIN users u ON u.user_id = s.owner_user_id`

  async function itemRow(tx: Transaction, actor: Actor, id: string, write = false, owned = true): Promise<SkillRow> {
    const [row] = await tx.rows<SkillRow>(`SELECT s.*, s.${key} AS skill_id, d.user_path, u.display_name AS author_name
      FROM ${items} s JOIN managed_skill_spaces d ON (d.workspace_id, d.user_id) = (s.workspace_id, s.owner_user_id)
      JOIN users u ON u.user_id = s.owner_user_id
      WHERE s.workspace_id = $1 AND s.${key} = $2 AND s.archived_at IS NULL
      AND ($3::text IS NULL OR s.owner_user_id = $3) ${write ? 'FOR UPDATE OF s' : ''}`,
      [actor.workspaceId, id, owned ? actor.userId : null])
    if (!row) throw new ServiceError('NOT_FOUND', 404)
    return row
  }

  async function installableVersionRow(tx: Transaction, id: string, version: number): Promise<InstallableVersionRow> {
    const [row] = await tx.rows<InstallableVersionRow>(`SELECT * FROM ${installableVersions} WHERE ${key} = $1 AND version_number = $2`, [id, version])
    if (!row) throw new ServiceError('NOT_FOUND', 404)
    return row
  }

  async function marketPublicationRow(tx: Transaction, id: string, requestId: string): Promise<MarketPublicationRow | undefined> {
    const [row] = await tx.rows<MarketPublicationRow>(`SELECT r.*${packageSelect}${categorySelect}
      FROM ${marketPublications} r ${categoryJoin} ${installableVersionJoin('r')} WHERE r.${key} = $1 AND r.request_id = $2`, [id, requestId])
    return row
  }

  async function marketListingStateRow(tx: Transaction, id: string): Promise<MarketListingStateRow | undefined> {
    const [row] = await tx.rows<MarketListingStateRow>(`SELECT r.*, ${listingEnabled} AS enabled${packageSelect}${categorySelect} ${marketListingStateJoin} ${installableVersionJoin('r')}
      WHERE l.${key} = $1`, [id])
    return row
  }

  function installationTarget(actor: Actor, projectId?: string) {
    return projectId === undefined ? { scope: 'user', column: 'user_id', parameter: '$2', value: actor.userId } as const
      : { scope: 'project', column: 'project_id', parameter: 'CAST($2 AS BIGINT)', value: projectId } as const
  }

  async function installedRows(tx: Transaction, actor: Actor, ids: string[] | null = null, projectId?: string): Promise<InstallationRow[]> {
    if (ids?.length === 0) return []
    const target = installationTarget(actor, projectId)
    const placeholders = ids?.map((_, index) => `$${index + 3}`).join(', ')
    return tx.rows<InstallationRow>(`SELECT ${installationFields} ${installationFrom}
      WHERE i.workspace_id = $1 AND i.${target.column} = ${target.parameter} ${placeholders ? `AND i.${key} IN (${placeholders})` : ''}
      ORDER BY i.installed_at DESC, i.${key}`, [actor.workspaceId, target.value, ...(ids ?? [])])
  }

  function projectInstallationRows(tx: Transaction, actor: Actor) {
    return tx.rows<InstallationRow & { project_id: string | number; project_name: string }>(`
      SELECT ${installationFields}, p.name AS project_name ${installationFrom}
      JOIN projects p ON (p.workspace_id, p.id) = (i.workspace_id, i.project_id)
      WHERE i.workspace_id = $1 AND i.scope_type = 'project' AND p.owner_user_id = $2
        AND p.removed_at IS NULL AND p.personal_owner_id IS NULL
      ORDER BY i.installed_at DESC, i.skill_id, i.project_id`, [actor.workspaceId, actor.userId])
  }

  return { itemRow, installableVersionRow, marketPublicationRow, marketListingStateRow, installationTarget, installedRows, projectInstallationRows,
    marketFrom, listingEnabled, marketFields: packageSelect + categorySelect, categoryName, categoryNameKey }
}

export function categoryKey(category: string): string {
  const key = directoryNameKey(category)
  if (Buffer.byteLength(key) > 256) throw new ServiceError('INVALID_INPUT', 400)
  return key
}

export function cursorKey(cursor?: string): [string | null, string | null] {
  if (cursor === undefined) return [null, null]
  try {
    if (cursor.length > 200) throw new Error('Invalid length')
    const buffer = Buffer.from(cursor, 'base64url')
    const value: unknown = JSON.parse(buffer.toString('utf8'))
    if (buffer.toString('base64url') === cursor && Array.isArray(value) && value.length === 2
      && typeof value[0] === 'string' && new Date(value[0]).toISOString() === value[0]
      && typeof value[1] === 'string' && managedSkillIdSchema.safeParse(value[1]).success) return [value[0], value[1]]
  } catch {
    // All malformed cursors use the same public error.
  }
  throw new ServiceError('INVALID_CURSOR', 400)
}
