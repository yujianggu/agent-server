import { managedSkillIdSchema } from '@agent-server/protocol'
import type { ManagedSkill, ManagedSkillInstallation, ManagedSkillPublication, ManagedSkillVersion } from '@agent-server/protocol'
import type { Transaction } from '../../adapters/persistence/database.js'
import { directoryNameKey } from '../../adapters/persistence/directory-names.js'
import { ServiceError } from '../../service-error.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import { sharedDraftBranch } from './draft-branch.js'
import { managedSkillMarketPath, packageDraftPath } from './package-paths.js'

export type OwnedSkill = ManagedSkill & { workId?: string; draftBranch: string; draftPath: string; marketPath: string }
export type PackageKind = 'skill' | 'plugin'
export type PackageMetadata = { packageVersion: string; packageDigest: string; pluginSkills?: { id: string; path: string }[] }
type PackageRow = { package_version?: string; package_digest?: string; plugin_skills?: PackageMetadata['pluginSkills'] }

type MetadataRow = { name: string; summary: string; icon: NonNullable<ManagedSkill['icon']> | null }
export type SkillListRow = MetadataRow & { skill_code: string; author_name: string }
export type SkillRow = SkillListRow & { skill_id: string; author_user_id: string; username: string;
  archived_at: Date | null; deleting_at?: Date | null; draft_started_at?: Date | null; draft_commit?: string | null }
export type InstallableVersionRow = MetadataRow & { version_number: number; draft_commit: string; scenario: string;
  trial_result: string; confirmed_at: Date; first_installed_at?: Date | null } & PackageRow
export type MarketPublicationRow = { request_id: string; version_number: number; market_commit: string;
  category: string; category_id?: string; category_name?: string; published_at: Date } & PackageRow
type MarketListingStateRow = MarketPublicationRow & { enabled: boolean }
export type MarketRow = SkillListRow & MarketListingStateRow & { skill_id: string }
export type InstallationRow = SkillListRow & { project_id?: number | string | null; skill_id: string; version_number: number;
  source_commit: string; source: 'mine' | 'market'; installed_at: Date } & PackageRow

// The repository interpolates only these fixed identifiers, never caller input.
export const packageTables = {
  skill: {
    kind: 'skill', operations: 'skill_install_git_operations',
    items: 'managed_skills', id: 'skill_id', identity: 'id', code: 'skill_code', author: 'created_by_user_id',
    installableVersions: 'managed_skill_installable_versions',
    marketPublications: 'managed_skill_market_publications',
    marketListings: 'market_items',
    installations: 'managed_skill_installations',
  },
  plugin: {
    kind: 'plugin', operations: 'plugin_install_git_operations',
    items: 'managed_plugins', id: 'plugin_id', identity: 'id', code: 'plugin_code', author: 'created_by_user_id',
    installableVersions: 'managed_plugin_versions',
    marketPublications: 'managed_plugin_releases',
    marketListings: 'market_items',
    installations: 'managed_plugin_installations',
  },
} as const

// Bind table names once per transaction. Both packages share the same installation logic.
const packageKind = Symbol('packageKind')
type PackageTransaction = Transaction & { [packageKind]?: PackageKind }

export function packageTransaction(tx: Transaction, kind: PackageKind): Transaction {
  if (storage(tx).kind === kind) return tx
  const scoped: PackageTransaction = {
    [packageKind]: kind, engine: tx.engine, rows: tx.rows.bind(tx), run: tx.run.bind(tx), exec: tx.exec.bind(tx),
  }
  return scoped
}

export function storage(tx: PackageTransaction) {
  return packageTables[tx[packageKind] ?? 'skill']
}

function metadata(row: MetadataRow): Pick<ManagedSkill, 'name' | 'summary' | 'icon'> {
  return { name: row.name, summary: row.summary, ...(row.icon === null ? {} : { icon: row.icon }) }
}

export function skillView(row: SkillListRow): ManagedSkill {
  return { id: row.skill_code, ...metadata(row), ...(row.author_name ? { authorName: row.author_name } : {}) }
}

export function managedPluginMarketPath(id: string): string {
  return managedSkillMarketPath(id).replace(/^skills\//, 'plugins/')
}

export function ownedView(row: SkillRow, kind: PackageKind): OwnedSkill {
  return { ...skillView(row), workId: row.skill_id, draftBranch: sharedDraftBranch, draftPath: packageDraftPath(kind, row.username, row.skill_code),
    marketPath: kind === 'skill' ? managedSkillMarketPath(row.skill_code) : managedPluginMarketPath(row.skill_code) }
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
  const plugin = row.package_digest ? { workId: String(row.skill_id) } : {}
  return { skill: { ...skillView(row), ...plugin }, ...(row.plugin_skills && { pluginSkills: row.plugin_skills }), version: row.version_number, source: row.source, ...(row.project_id == null ? {} : { projectId: String(row.project_id) }),
    commit: row.source_commit, installedAt: row.installed_at.toISOString(), ...packageView(row) }
}

export function packageRecords(kind: PackageKind) {
  const { items, installableVersions, marketPublications, marketListings, installations, id: key, identity, code, author } = packageTables[kind]
  const identityParameter = (number = 1) => `CAST($${number} AS BIGINT)`
  const packageSelect = kind === 'plugin' ? ', v.package_version, v.package_digest, v.plugin_skills' : ''
  const categoryJoin = 'JOIN skill_market_categories c ON c.category_id = r.category_id'
  const categorySelect = ', c.name AS category_name'
  const categoryName = 'c.name'
  const categoryNameKey = 'c.name_key'
  const installableVersionJoin = (alias: 'r' | 'i') => `JOIN ${installableVersions} v ON (v.${key}, v.version_number) = (${alias}.${key}, ${alias}.version_number)`
  const installationFields = `i.*, ${kind === 'plugin' ? 'i.plugin_id AS skill_id, i.plugin_code AS skill_code,' : ''} v.name, v.summary, v.icon, u.display_name AS author_name${packageSelect}`
  const installationFrom = `FROM ${installations} i ${installableVersionJoin('i')}
    JOIN ${items} s ON s.${identity} = i.${key} JOIN users u ON u.user_id = s.${author}`
  const listingEnabled = "(l.status = 'published')"
  const officialSkill = ` AND l.kind = '${kind}' AND l.source_type = 'official'`
  const marketListingStateJoin = `FROM ${marketListings} l JOIN ${marketPublications} r ON (r.${key}, r.request_id) = (l.${key}, l.request_id)${officialSkill} ${categoryJoin}`
  // Source visibility affects discovery and new installs, never the author's publication history.
  const visibleSource = 'JOIN market_sources origin ON origin.source_code = l.source_code AND origin.enabled'
  const marketFrom = `${marketListingStateJoin} ${visibleSource} ${installableVersionJoin('r')}
    JOIN ${items} s ON s.${identity} = l.${key} JOIN users u ON u.user_id = s.${author}`

  // A public code is only meaningful within its author's directory or the official market.
  // For an existing installation the caller already has the permanent package identity.
  async function itemRow(tx: Transaction, actor: Actor, id: string, write = false,
    lookup: 'owned' | 'market' | 'identity' | 'lifecycle' = 'owned', workId?: string): Promise<SkillRow> {
    const authorOnly = lookup === 'owned' || lookup === 'lifecycle'
    const includeArchived = lookup === 'identity' || lookup === 'lifecycle'
    const fromCard = lookup === 'market'
    const join = fromCard ? `JOIN market_items l ON l.${key} = s.id${officialSkill} ${visibleSource}` : ''
    const match = fromCard ? `l.${code}` : `s.${lookup === 'identity' ? identity : code}`
    const [row] = await tx.rows<SkillRow>(`SELECT s.${identity} AS skill_id, s.${code} AS skill_code, s.name, s.summary, s.icon,
        s.archived_at, s.deleting_at, s.draft_started_at, s.draft_commit, u.user_id AS author_user_id, u.username, u.display_name AS author_name
      FROM ${items} s JOIN users u ON u.user_id = s.${author} ${join}
      WHERE ${match} = ${lookup === 'identity' ? identityParameter() : '$1'} ${includeArchived ? '' : 'AND s.archived_at IS NULL'}
      ${authorOnly ? `AND s.${author} = $2` : ''} ${write ? 'FOR UPDATE OF s' : ''}`,
      authorOnly ? [id, actor.userId] : [id])
    if (!row) throw new ServiceError('NOT_FOUND', 404)
    const permanentId = String(row.skill_id)
    if (workId !== undefined && workId !== permanentId) throw new ServiceError('SKILL_WORK_CHANGED', 409)
    if (row.deleting_at && lookup !== 'lifecycle') throw new ServiceError('SKILL_DELETING', 409)
    return { ...row, skill_id: permanentId }
  }

  async function installableVersionRow(tx: Transaction, id: string, version: number): Promise<InstallableVersionRow> {
    const [row] = await tx.rows<InstallableVersionRow>(`SELECT * FROM ${installableVersions} WHERE ${key} = ${identityParameter()} AND version_number = $2`, [id, version])
    if (!row) throw new ServiceError('NOT_FOUND', 404)
    return row
  }

  async function marketPublicationRow(tx: Transaction, id: string, requestId: string): Promise<MarketPublicationRow | undefined> {
    const [row] = await tx.rows<MarketPublicationRow>(`SELECT r.*${packageSelect}${categorySelect}
      FROM ${marketPublications} r ${categoryJoin} ${installableVersionJoin('r')} WHERE r.${key} = ${identityParameter()} AND r.request_id = $2`, [id, requestId])
    return row
  }

  async function marketListingStateRow(tx: Transaction, id: string): Promise<MarketListingStateRow | undefined> {
    const [row] = await tx.rows<MarketListingStateRow>(`SELECT r.*, ${listingEnabled} AS enabled${packageSelect}${categorySelect} ${marketListingStateJoin} ${installableVersionJoin('r')}
      WHERE l.${key} = ${identityParameter()}`, [id])
    return row
  }

  function installationTarget(actor: Actor, projectId?: string) {
    return projectId === undefined ? { scope: 'user', column: 'user_id', parameter: '$1', value: actor.userId } as const
      : { scope: 'project', column: 'project_id', parameter: 'CAST($1 AS BIGINT)', value: projectId } as const
  }

  async function installedRows(tx: Transaction, actor: Actor, ids: string[] | null = null, projectId?: string): Promise<InstallationRow[]> {
    if (ids?.length === 0) return []
    const target = installationTarget(actor, projectId)
    const placeholders = ids?.map((_, index) => identityParameter(index + 2)).join(', ')
    const rows = await tx.rows<InstallationRow>(`SELECT ${installationFields} ${installationFrom}
      WHERE i.${target.column} = ${target.parameter} ${placeholders ? `AND i.${key} IN (${placeholders})` : ''}
      ORDER BY i.installed_at DESC, i.${key}`, [target.value, ...(ids ?? [])])
    return rows.map(row => ({ ...row, skill_id: String(row.skill_id) }))
  }

  async function installedByCode(tx: Transaction, actor: Actor, skillCode: string, projectId?: string) {
    const target = installationTarget(actor, projectId)
    const [row] = await tx.rows<InstallationRow>(`SELECT ${installationFields} ${installationFrom}
      WHERE i.${target.column} = ${target.parameter} AND i.${code} = $2`, [target.value, skillCode])
    return row && { ...row, skill_id: String(row.skill_id) }
  }

  function projectInstallationRows(tx: Transaction, actor: Actor) {
    return tx.rows<InstallationRow & { project_id: string | number; project_name: string }>(`
      SELECT ${installationFields}, p.name AS project_name ${installationFrom}
      JOIN projects p ON p.id = i.project_id
      WHERE i.scope_type = 'project' AND p.owner_user_id = $1
        AND p.removed_at IS NULL AND p.personal_owner_id IS NULL
      ORDER BY i.installed_at DESC, i.${key}, i.project_id`, [actor.userId])
  }

  return { itemRow, installableVersionRow, marketPublicationRow, marketListingStateRow, identityParameter,
    installationTarget, installedRows, installedByCode, projectInstallationRows,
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
