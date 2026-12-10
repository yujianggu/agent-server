import { expertIdSchema, type Expert } from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { builtinExperts } from '../../modules/experts/builtins.js'
import type { Transaction } from './database.js'
import type { IdentityRow } from './generated-identity.js'
import { StoreError } from './model.js'

export type ExpertConfiguration = Required<Pick<Expert, 'name' | 'icon' | 'description' | 'category' | 'instruction' | 'skillIds' | 'pluginIds'>>
export type ExpertHead = Pick<Expert, 'id' | 'code' | 'enabled' | 'version' | 'folderId' | 'category'> & {
  owner_id: string
  availability_generation: number
}
type ExpertSource = NonNullable<Expert['source']>
type ExpertAccess = { source: ExpertSource; version: number }
type FolderReferenceRow = { folderId: IdentityRow['id'] | null }
type ProfileRow = Omit<Expert, 'id' | 'pinned' | 'builtin' | 'canManage' | 'instruction' | 'skillIds' | 'pluginIds' | 'folderId'> & IdentityRow & FolderReferenceRow & {
  instruction: string | null
  skillIds: string[] | null
  pluginIds: string[] | null
}
export type ExpertProfile = Omit<Expert, 'pinned'>

export function builtinExpert(id: string) {
  return builtinExperts().find(expert => expert.id === id.toLowerCase())
}

export async function loadExpertHead(
  tx: Transaction, workspaceId: string, id: string,
  lock: '' | 'FOR SHARE OF expert' | 'FOR NO KEY UPDATE OF expert' = '',
): Promise<ExpertHead | undefined> {
  if (!expertIdSchema.safeParse(id).success) return undefined
  const [head] = await tx.rows<Omit<ExpertHead, 'id' | 'folderId'> & IdentityRow & FolderReferenceRow>(`
    SELECT expert.id, expert.code, expert.enabled, expert.version, expert.owner_id,
      expert.availability_generation,
      expert.folder_id AS "folderId", COALESCE(folder.name, '') AS category
    FROM experts expert
    LEFT JOIN expert_folders folder ON (folder.workspace_id, folder.id) = (expert.workspace_id, expert.folder_id)
    WHERE expert.workspace_id = $1 AND expert.id = CAST($2 AS BIGINT) AND expert.removed_at IS NULL ${lock}
  `, [workspaceId, id])
  return head && { ...head, id: String(head.id), folderId: head.folderId === null ? null : String(head.folderId) }
}

export function loadConfiguration(tx: Transaction, workspaceId: string, id: string, version: number) {
  return tx.rows<ExpertConfiguration>(`
    SELECT name, icon, description, category, instruction, skill_ids AS "skillIds", plugin_ids AS "pluginIds"
    FROM expert_revisions WHERE workspace_id = $1 AND expert_id = CAST($2 AS BIGINT) AND version = $3
  `, [workspaceId, id, version])
}

const source = `CASE WHEN expert.owner_id = $2 THEN 'owner'
  WHEN direct_share.user_id IS NOT NULL THEN 'shared'
  ELSE 'market' END`
const revision = `CASE WHEN expert.owner_id = $2 OR direct_share.user_id IS NOT NULL
  THEN expert.version ELSE installation.version END`
const visible = `expert.owner_id = $2 OR direct_share.user_id IS NOT NULL OR installation.version IS NOT NULL`

function accessJoins(exactVersion = false) {
  return `
    LEFT JOIN expert_shares direct_share
      ON (direct_share.workspace_id, direct_share.expert_id, direct_share.user_id) = (expert.workspace_id, expert.id, $2)
    LEFT JOIN expert_market_installs installation
      ON (installation.workspace_id, installation.expert_id, installation.user_id) = (expert.workspace_id, expert.id, $2)
      AND installation.version = (
        SELECT MAX(installed.version) FROM expert_market_installs installed
        WHERE (installed.workspace_id, installed.expert_id, installed.user_id) = (expert.workspace_id, expert.id, $2)
        ${exactVersion ? 'AND installed.version = $4' : ''}
      )
  `
}

// An exact historical revision is available to a market-only caller when that revision
// was previously installed by the caller and their installation has not been removed.
export async function accessExpert(tx: Transaction, actor: Actor, id: string, version?: number) {
  const values = [actor.workspaceId, actor.userId, id]
  const [access] = await tx.rows<ExpertAccess>(`
    SELECT ${source} AS source, ${revision} AS version FROM experts expert
    ${accessJoins(version !== undefined)}
    WHERE expert.workspace_id = $1 AND expert.id = CAST($3 AS BIGINT) AND expert.removed_at IS NULL AND (${visible})
  `, version === undefined ? values : [...values, version])
  return access ? { ...access, version: version ?? access.version } : undefined
}

export async function requireExpertOwner(tx: Transaction, actor: Actor, id: string, mutable = false) {
  if (builtinExpert(id)) throw new StoreError('FORBIDDEN', 403)
  const head = await loadExpertHead(tx, actor.workspaceId, id, mutable ? 'FOR NO KEY UPDATE OF expert' : '')
  if (!head) throw new StoreError('NOT_FOUND', 404)
  if (head.owner_id !== actor.userId) {
    if (!await accessExpert(tx, actor, id)) throw new StoreError('NOT_FOUND', 404)
    throw new StoreError('FORBIDDEN', 403)
  }
  return head
}

export async function visibleExpertProfiles(tx: Transaction, actor: Actor, id?: string): Promise<ExpertProfile[]> {
  if (id !== undefined && !expertIdSchema.safeParse(id).success) return []
  const values = [actor.workspaceId, actor.userId]
  const profiles = await tx.rows<ProfileRow>(`
    SELECT expert.id, expert.code, expert.enabled, expert.folder_id AS "folderId",
      COALESCE(folder.name, '') AS category, config.name, config.icon, config.description, config.version,
      CASE WHEN expert.owner_id = $2 THEN config.skill_ids ELSE NULL END AS "skillIds",
      CASE WHEN expert.owner_id = $2 THEN config.plugin_ids ELSE NULL END AS "pluginIds",
      ${id === undefined ? 'NULL' : 'CASE WHEN expert.owner_id = $2 THEN config.instruction ELSE NULL END'} AS instruction,
      installation.version AS "installedVersion", ${source} AS source
    FROM experts expert
    ${accessJoins()}
    JOIN expert_revisions config ON (config.workspace_id, config.expert_id) = (expert.workspace_id, expert.id)
      AND config.version = ${revision}
    LEFT JOIN expert_folders folder ON (folder.workspace_id, folder.id) = (expert.workspace_id, expert.folder_id)
    WHERE expert.workspace_id = $1 AND expert.removed_at IS NULL AND (${visible})
      ${id === undefined ? '' : 'AND expert.id = CAST($3 AS BIGINT)'}
    ORDER BY expert.code
  `, id === undefined ? values : [...values, id])
  return profiles.map(({ id, folderId, instruction, skillIds, pluginIds, ...profile }) => {
    const canManage = profile.source === 'owner'
    return {
      ...profile, id: String(id), folderId: folderId === null ? null : String(folderId), builtin: false, canManage,
      skillIds: skillIds ?? [],
      pluginIds: pluginIds ?? [],
      ...(instruction === null ? {} : { instruction }),
    }
  })
}
