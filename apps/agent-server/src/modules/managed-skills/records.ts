import { managedSkillIdSchema } from '@agent-server/protocol'
import type { ManagedSkill, ManagedSkillInstallation, ManagedSkillPublication, ManagedSkillVersion } from '@agent-server/protocol'
import type { Transaction } from '../../adapters/persistence/database.js'
import { directoryNameKey } from '../../adapters/persistence/directory-names.js'
import { ServiceError } from '../../service-error.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import { legacySpacePath, managedSkillMarketPath } from './draft-spaces.js'

export type OwnedSkill = ManagedSkill & { draftBranch: string; draftPath: string; legacyDraftPath: string; marketPath: string }

type MetadataRow = { name: string; summary: string; icon: NonNullable<ManagedSkill['icon']> | null }
export type SkillRow = MetadataRow & { skill_id: string; workspace_id: string; owner_user_id: string;
  draft_branch: string; user_path: string; author_name: string }
export type VersionRow = MetadataRow & { version_number: number; draft_commit: string; scenario: string;
  trial_result: string; confirmed_at: Date }
export type PublicationRow = { request_id: string; version_number: number; market_commit: string;
  category: string; published_at: Date; enabled: boolean }
export type MarketRow = MetadataRow & PublicationRow & { skill_id: string; author_name: string }
export type InstallationRow = MetadataRow & { skill_id: string; version_number: number; author_name: string;
  source_commit: string; source: 'mine' | 'market'; installed_at: Date }

export const marketFrom = `FROM managed_skill_listings l JOIN managed_skill_releases r
  ON (r.skill_id, r.request_id) = (l.skill_id, l.request_id)
  JOIN managed_skill_versions v ON (v.skill_id, v.version_number) = (r.skill_id, r.version_number)
  JOIN managed_skills s ON s.skill_id = l.skill_id JOIN users u ON u.user_id = s.owner_user_id`

function metadata(row: MetadataRow): Pick<ManagedSkill, 'name' | 'summary' | 'icon'> {
  return { name: row.name, summary: row.summary, ...(row.icon === null ? {} : { icon: row.icon }) }
}

export function skillView(row: MetadataRow & { skill_id: string; author_name: string }): ManagedSkill {
  return { id: row.skill_id, ...metadata(row), ...(row.author_name ? { authorName: row.author_name } : {}) }
}

export function ownedView(row: SkillRow): OwnedSkill {
  return { ...skillView(row), draftBranch: row.draft_branch, draftPath: `${row.user_path}/${row.skill_id}`,
    legacyDraftPath: `${legacySpacePath(row.workspace_id, row.owner_user_id)}/${row.skill_id}`,
    marketPath: managedSkillMarketPath(row.workspace_id, row.skill_id) }
}

export function versionView(row: VersionRow): ManagedSkillVersion {
  return { ...metadata(row), version: row.version_number, commit: row.draft_commit,
    scenario: row.scenario, result: row.trial_result, createdAt: row.confirmed_at.toISOString() }
}

export function publicationView(row: PublicationRow): ManagedSkillPublication {
  return { version: row.version_number, commit: row.market_commit, category: row.category,
    status: row.enabled ? 'published' : 'unlisted', publishedAt: row.published_at.toISOString() }
}

export function installationView(row: InstallationRow): ManagedSkillInstallation {
  return { skill: skillView(row), version: row.version_number, source: row.source,
    commit: row.source_commit, installedAt: row.installed_at.toISOString() }
}

export async function skillRow(tx: Transaction, actor: Actor, id: string, write = false, owned = true): Promise<SkillRow> {
  const [row] = await tx.rows<SkillRow>(`SELECT s.*, d.draft_branch, d.user_path, u.display_name AS author_name
    FROM managed_skills s JOIN managed_skill_spaces d ON (d.workspace_id, d.user_id) = (s.workspace_id, s.owner_user_id)
    JOIN users u ON u.user_id = s.owner_user_id
    WHERE s.workspace_id = $1 AND s.skill_id = $2 AND s.archived_at IS NULL
    AND ($3::text IS NULL OR s.owner_user_id = $3) ${write ? 'FOR UPDATE OF s' : ''}`,
    [actor.workspaceId, id, owned ? actor.userId : null])
  if (!row) throw new ServiceError('NOT_FOUND', 404)
  return row
}

export async function versionRow(tx: Transaction, id: string, version: number): Promise<VersionRow> {
  const [row] = await tx.rows<VersionRow>('SELECT * FROM managed_skill_versions WHERE skill_id = $1 AND version_number = $2', [id, version])
  if (!row) throw new ServiceError('NOT_FOUND', 404)
  return row
}

export async function releaseRow(tx: Transaction, id: string, requestId: string): Promise<PublicationRow | undefined> {
  const [row] = await tx.rows<PublicationRow>(`SELECT r.*, true AS enabled FROM managed_skill_releases r
    WHERE r.skill_id = $1 AND r.request_id = $2`, [id, requestId])
  return row
}

export async function listingRow(tx: Transaction, id: string): Promise<PublicationRow | undefined> {
  const [row] = await tx.rows<PublicationRow>(`SELECT r.*, l.enabled FROM managed_skill_listings l JOIN managed_skill_releases r
    ON (r.skill_id, r.request_id) = (l.skill_id, l.request_id) WHERE l.skill_id = $1`, [id])
  return row
}

export async function installedRows(tx: Transaction, actor: Actor, ids: string[] | null = null): Promise<InstallationRow[]> {
  if (ids?.length === 0) return []
  const placeholders = ids?.map((_, index) => `$${index + 3}`).join(', ')
  return tx.rows<InstallationRow>(`SELECT i.*, v.name, v.summary, v.icon, u.display_name AS author_name
    FROM managed_skill_installations i JOIN managed_skill_versions v
    ON (i.skill_id, i.version_number) = (v.skill_id, v.version_number)
    JOIN managed_skills s ON s.skill_id = i.skill_id JOIN users u ON u.user_id = s.owner_user_id
    WHERE i.workspace_id = $1 AND i.user_id = $2 ${placeholders ? `AND i.skill_id IN (${placeholders})` : ''}
    ORDER BY i.installed_at DESC, i.skill_id`, [actor.workspaceId, actor.userId, ...(ids ?? [])])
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
