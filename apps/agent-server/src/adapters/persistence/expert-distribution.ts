import {
  expertIdSchema, type ExpertDisableImpact, type ExpertInstallationInput, type ExpertPublication, type ExpertPublicationInput,
  type ExpertShareInput, type ExpertShares,
} from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { ExpertMarketListing, ValidateExpertBindings } from '../../modules/experts/ports/expert-repository.js'
import type { Transaction } from './database.js'
import { accessExpert, builtinExpert, loadConfiguration, loadExpertHead, requireExpertOwner } from './expert-access.js'
import { classificationColumns, classificationJoins, presentClassification, requireActiveMarketCategory,
  type ClassificationRow } from './expert-market-classification.js'
import type { IdentityRow } from './generated-identity.js'
import { checkAccess, requiredRow, StoreError } from './model.js'

type Listing = ClassificationRow & { version: number; listed: boolean | number }
type MemberRow = { id: string; name: string; shared: boolean | number }
type MarketRow = Omit<ExpertMarketListing, 'id' | 'canManage' | 'classification'> & IdentityRow & ClassificationRow & { owner_id: string }

async function listing(tx: Transaction, workspaceId: string, id: string) {
  const [row] = await tx.rows<Listing>(`
    SELECT market.version, market.listed, ${classificationColumns}
    FROM expert_market_listings market
    ${classificationJoins}
    WHERE market.workspace_id = $1 AND market.expert_id = CAST($2 AS BIGINT)
  `, [workspaceId, id])
  return row
}

export async function validateListedExpertBindings(
  tx: Transaction, workspaceId: string, id: string, enabledVersion: number, validateBindings: ValidateExpertBindings,
) {
  const market = await listing(tx, workspaceId, id)
  if (market?.listed && market.version !== enabledVersion) {
    await validateBindings(requiredRow(await loadConfiguration(tx, workspaceId, id, market.version)))
  }
}

async function loadExpertShares(tx: Transaction, actor: Actor, id: string): Promise<ExpertShares> {
  const members = await tx.rows<MemberRow>(`
    SELECT membership.user_id AS id, COALESCE(NULLIF(person.display_name, ''), membership.user_id) AS name,
      direct_share.user_id IS NOT NULL AS shared
    FROM workspace_memberships membership
    JOIN users person ON person.user_id = membership.user_id
    LEFT JOIN expert_shares direct_share
      ON (direct_share.workspace_id, direct_share.expert_id, direct_share.user_id) = (membership.workspace_id, CAST($2 AS BIGINT), membership.user_id)
    WHERE membership.workspace_id = $1 AND membership.user_id <> $3
      AND ((membership.active AND person.active) OR direct_share.user_id IS NOT NULL)
    ORDER BY name, membership.user_id
  `, [actor.workspaceId, id, actor.userId])
  return members.map(member => ({ ...member, shared: Boolean(member.shared) }))
}

async function loadExpertPublication(tx: Transaction, workspaceId: string, id: string): Promise<ExpertPublication> {
  const market = await listing(tx, workspaceId, id)
  if (!market) return { state: 'unpublished', version: null, classification: null }
  return { state: market.listed ? 'listed' : 'unlisted', version: market.version, classification: presentClassification(market) }
}

export async function listExpertMarket(tx: Transaction, actor: Actor, expertId?: string): Promise<ExpertMarketListing[]> {
  await checkAccess(tx, actor, null)
  if (expertId !== undefined && !expertIdSchema.safeParse(expertId).success) return []
  const entries = await tx.rows<MarketRow>(`
    SELECT expert.id, config.name, config.icon, config.description, market.version,
      expert.enabled, expert.owner_id, COALESCE(NULLIF(creator.display_name, ''), '工作区成员') AS author,
      config.skill_ids AS "skillIds", config.plugin_ids AS "pluginIds",
      ${classificationColumns},
      (SELECT MAX(installed.version) FROM expert_market_installs installed
        WHERE (installed.workspace_id, installed.expert_id, installed.user_id) = (market.workspace_id, market.expert_id, $2)
      ) AS "installedVersion"
    FROM expert_market_listings market
    JOIN experts expert ON (expert.workspace_id, expert.id) = (market.workspace_id, market.expert_id)
    JOIN expert_revisions config
      ON (config.workspace_id, config.expert_id, config.version) = (market.workspace_id, market.expert_id, market.version)
    JOIN users creator ON creator.user_id = expert.owner_id
    ${classificationJoins}
    WHERE market.workspace_id = $1 AND market.listed AND expert.removed_at IS NULL
      ${expertId === undefined ? '' : 'AND expert.id = CAST($3 AS BIGINT)'}
    ORDER BY config.name, market.expert_id
  `, expertId === undefined ? [actor.workspaceId, actor.userId] : [actor.workspaceId, actor.userId, expertId])
  return entries.map(({ id, owner_id, installedVersion, domain_id, domain_name, category_id, category_name, ...entry }) => ({
    ...entry, id: String(id), installedVersion: installedVersion === null ? null : Number(installedVersion), canManage: owner_id === actor.userId,
    classification: presentClassification({ domain_id, domain_name, category_id, category_name }),
  }))
}

export async function expertShares(tx: Transaction, actor: Actor, id: string): Promise<ExpertShares> {
  await checkAccess(tx, actor, null)
  const head = await requireExpertOwner(tx, actor, id)
  return loadExpertShares(tx, actor, head.id)
}

export async function expertPublication(tx: Transaction, actor: Actor, id: string): Promise<ExpertPublication> {
  await checkAccess(tx, actor, null)
  const head = await requireExpertOwner(tx, actor, id)
  return loadExpertPublication(tx, actor.workspaceId, head.id)
}

export async function setExpertShare(tx: Transaction, actor: Actor, id: string, input: ExpertShareInput): Promise<ExpertShares> {
  await checkAccess(tx, actor, null)
  const head = await requireExpertOwner(tx, actor, id, true)
  const values = [actor.workspaceId, head.id, input.userId]
  if (input.userId === actor.userId) throw new StoreError('INVALID_INPUT', 400)
  if (input.shared) {
    const [member] = await tx.rows(`
      SELECT 1 FROM workspace_memberships membership JOIN users person ON person.user_id = membership.user_id
      WHERE membership.workspace_id = $1 AND membership.user_id = $2 AND membership.active AND person.active
      FOR SHARE
    `, [actor.workspaceId, input.userId])
    if (!member) throw new StoreError('NOT_FOUND', 404)
    await tx.run(`
      INSERT INTO expert_shares (workspace_id, expert_id, user_id)
      VALUES ($1, CAST($2 AS BIGINT), $3) ON CONFLICT (workspace_id, expert_id, user_id) DO NOTHING
    `, values)
  } else {
    await tx.run('DELETE FROM expert_shares WHERE workspace_id = $1 AND expert_id = CAST($2 AS BIGINT) AND user_id = $3', values)
  }
  return loadExpertShares(tx, actor, head.id)
}

export async function setExpertPublication(
  tx: Transaction, actor: Actor, id: string, input: ExpertPublicationInput, validateBindings?: ValidateExpertBindings,
): Promise<ExpertPublication> {
  await checkAccess(tx, actor, null)
  const head = await requireExpertOwner(tx, actor, id, true)
  const scope = [actor.workspaceId, head.id]
  if (input.listed) {
    if (!head.enabled) throw new StoreError('EXPERT_UNAVAILABLE', 422)
    if (input.version !== undefined && input.version !== head.version) throw new StoreError('EXPERT_VERSION_CONFLICT', 409)
    const categoryId = await requireActiveMarketCategory(tx,
      input.categoryId ?? (await listing(tx, actor.workspaceId, head.id))?.category_id)
    if (validateBindings) await validateBindings(requiredRow(await loadConfiguration(tx, actor.workspaceId, head.id, head.version)))
    await tx.run(`
      INSERT INTO expert_market_listings (workspace_id, expert_id, version, listed, category_id)
      VALUES ($1, CAST($2 AS BIGINT), $3, true, $4) ON CONFLICT (workspace_id, expert_id) DO UPDATE
      SET version = EXCLUDED.version, listed = EXCLUDED.listed, category_id = EXCLUDED.category_id
    `, [...scope, head.version, categoryId])
  } else {
    await tx.run('UPDATE expert_market_listings SET listed = false WHERE workspace_id = $1 AND expert_id = CAST($2 AS BIGINT) AND listed', scope)
  }
  return loadExpertPublication(tx, actor.workspaceId, head.id)
}

export async function classifyExpertPublication(tx: Transaction, actor: Actor, id: string, categoryId: string): Promise<ExpertPublication> {
  await checkAccess(tx, actor, null)
  const head = await requireExpertOwner(tx, actor, id, true)
  const current = await listing(tx, actor.workspaceId, head.id)
  if (!current) throw new StoreError('NOT_FOUND', 404)
  const category = await requireActiveMarketCategory(tx, categoryId)
  if (category !== current.category_id) await tx.run(`
    UPDATE expert_market_listings SET category_id = $3 WHERE workspace_id = $1 AND expert_id = CAST($2 AS BIGINT)
  `, [actor.workspaceId, head.id, category])
  return loadExpertPublication(tx, actor.workspaceId, head.id)
}

export async function setExpertInstallation(
  tx: Transaction, actor: Actor, id: string, input: ExpertInstallationInput, validateBindings?: ValidateExpertBindings,
): Promise<{ id: string }> {
  await checkAccess(tx, actor, null)
  if (builtinExpert(id)) throw new StoreError('FORBIDDEN', 403)
  const head = await loadExpertHead(tx, actor.workspaceId, id, 'FOR NO KEY UPDATE OF expert')
  if (!head) throw new StoreError('NOT_FOUND', 404)
  const scope = [actor.workspaceId, head.id, actor.userId]
  const market = await listing(tx, actor.workspaceId, head.id)
  if (!input.installed) {
    const removed = await tx.run('DELETE FROM expert_market_installs WHERE workspace_id = $1 AND expert_id = CAST($2 AS BIGINT) AND user_id = $3', scope)
    if (!removed && !market?.listed && !await accessExpert(tx, actor, head.id)) throw new StoreError('NOT_FOUND', 404)
    return { id: head.id }
  }
  if (!market?.listed) throw new StoreError('NOT_FOUND', 404)
  if (head.owner_id === actor.userId) throw new StoreError('FORBIDDEN', 403)
  if (!head.enabled) throw new StoreError('EXPERT_UNAVAILABLE', 422)
  if (input.version !== undefined && input.version !== market.version) throw new StoreError('EXPERT_VERSION_CONFLICT', 409)
  if (validateBindings) await validateBindings(requiredRow(await loadConfiguration(tx, actor.workspaceId, head.id, market.version)))
  await tx.run(`
    INSERT INTO expert_market_installs (workspace_id, expert_id, user_id, version)
    VALUES ($1, CAST($2 AS BIGINT), $3, $4) ON CONFLICT (workspace_id, expert_id, user_id, version) DO NOTHING
  `, [...scope, market.version])
  return { id: head.id }
}

export async function expertDisableImpact(tx: Transaction, actor: Actor, id: string): Promise<ExpertDisableImpact> {
  await checkAccess(tx, actor, null)
  const head = await requireExpertOwner(tx, actor, id)
  const [usage] = await tx.rows<{ count: number | string }>(`
    SELECT COUNT(*) AS count FROM workspace_memberships membership JOIN users person ON person.user_id = membership.user_id
    WHERE membership.workspace_id = $1 AND membership.user_id <> $3 AND membership.active AND person.active
      AND (EXISTS (
        SELECT 1 FROM expert_shares direct_share
        WHERE (direct_share.workspace_id, direct_share.expert_id, direct_share.user_id) = (membership.workspace_id, CAST($2 AS BIGINT), membership.user_id)
      ) OR EXISTS (
        SELECT 1 FROM expert_market_installs installation
        WHERE (installation.workspace_id, installation.expert_id, installation.user_id) = (membership.workspace_id, CAST($2 AS BIGINT), membership.user_id)
      ))
  `, [actor.workspaceId, head.id, actor.userId])
  const [conversations] = await tx.rows<{ count: number | string }>(`
    SELECT COUNT(*) AS count FROM conversations chat WHERE chat.workspace_id = $1 AND (
      chat.default_expert_id = CAST($2 AS BIGINT) OR EXISTS (
        SELECT 1 FROM turns turn_row
        WHERE (turn_row.workspace_id, turn_row.conversation_id) = (chat.workspace_id, chat.id)
          AND turn_row.expert_id = CAST($2 AS BIGINT)
      )
    )
  `, [actor.workspaceId, head.id])
  const [jobs] = await tx.rows<{ queued: number | string; dispatched: number | string }>(`
    SELECT COUNT(CASE WHEN job.state IN ('queued', 'claimed') THEN 1 END) AS queued,
      COUNT(CASE WHEN job.state = 'dispatched' THEN 1 END) AS dispatched
    FROM turns turn_row JOIN execution_jobs job ON (job.workspace_id, job.turn_id) = (turn_row.workspace_id, turn_row.turn_id)
    WHERE turn_row.workspace_id = $1 AND turn_row.expert_id = CAST($2 AS BIGINT) AND job.state <> 'closed'
  `, [actor.workspaceId, head.id])
  return {
    affectedUsers: Number(usage?.count ?? 0), conversations: Number(conversations?.count ?? 0),
    queued: Number(jobs?.queued ?? 0), dispatched: Number(jobs?.dispatched ?? 0),
  }
}
