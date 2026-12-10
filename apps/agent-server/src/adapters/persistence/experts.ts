import { isDeepStrictEqual } from 'node:util'
import {
  defaultExpertIcon, expertIdSchema, type Expert, type ExpertFolder, type ExpertFolderInput, type ExpertFolderUpdate,
  type ExpertInput, type ExpertInstallationInput, type ExpertPublicationInput, type ExpertShareInput, type ExpertUpdate,
} from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { builtinExperts } from '../../modules/experts/builtins.js'
import type { ExpertRepository, ExpertRevision, ValidateExpertBindings } from '../../modules/experts/ports/expert-repository.js'
import type { Database, Transaction } from './database.js'
import { builtinAssignment, createFolderRow, ensureDefaultExpertCategories, loadFolder, lockExpertCategories,
  presentFolder, resolveAssignment, updateCategory, type FolderRow } from './expert-categories.js'
import { accessExpert, builtinExpert, loadConfiguration, loadExpertHead, requireExpertOwner, visibleExpertProfiles,
  type ExpertConfiguration, type ExpertProfile } from './expert-access.js'
import { classifyExpertPublication, expertDisableImpact, expertPublication, expertShares, listExpertMarket, setExpertInstallation,
  setExpertPublication, setExpertShare, validateListedExpertBindings } from './expert-distribution.js'
import { listExpertMarketTaxonomy } from './expert-market-classification.js'
import { insertWithIdentity } from './generated-identity.js'
import { claimRequest, recordRequest, requestKey } from './idempotency.js'
import { checkAccess, requiredRow, StoreError } from './model.js'

function configuration(input: ExpertInput): ExpertConfiguration {
  return {
    name: input.name, icon: input.icon ?? defaultExpertIcon, description: input.description ?? '', category: input.category ?? '',
    instruction: input.instruction, skillIds: input.skillIds ?? [], pluginIds: input.pluginIds ?? [],
  }
}

function revision(
  id: string, version: number, config: ExpertConfiguration, source: NonNullable<Expert['source']>, availabilityGeneration: number,
): ExpertRevision {
  const { name, instruction, skillIds, pluginIds } = config
  return { id, name, version, instruction, skillIds, pluginIds, source, availabilityGeneration }
}

async function insertRevision(tx: Transaction, workspaceId: string, id: string, version: number, config: ExpertConfiguration) {
  await tx.rows(`
    INSERT INTO expert_revisions (workspace_id, expert_id, version, name, icon, description, category, instruction, skill_ids, plugin_ids)
    VALUES ($1, CAST($2 AS BIGINT), $3, $4, $5, $6, $7, $8, $9, $10)
  `, [workspaceId, id, version, config.name, config.icon, config.description, config.category, config.instruction, config.skillIds, config.pluginIds])
}

async function loadProfile(tx: Transaction, actor: Actor, id: string, lock = false): Promise<ExpertProfile> {
  const preset = builtinExpert(id)
  if (preset) return { ...preset, ...await builtinAssignment(tx, actor.workspaceId), source: 'builtin', installedVersion: null }
  if (lock && !await loadExpertHead(tx, actor.workspaceId, id, 'FOR SHARE OF expert')) throw new StoreError('NOT_FOUND', 404)
  const [profile] = await visibleExpertProfiles(tx, actor, id)
  if (!profile) throw new StoreError('NOT_FOUND', 404)
  return profile
}

async function isPinned(tx: Transaction, actor: Actor, id: string) {
  const rows = await tx.rows('SELECT 1 FROM expert_pins WHERE (workspace_id, user_id, expert_id) = ($1, $2, CAST($3 AS BIGINT))',
    [actor.workspaceId, actor.userId, id])
  return rows.length > 0
}

async function detail(tx: Transaction, actor: Actor, id: string): Promise<Expert> {
  const expert = await loadProfile(tx, actor, id)
  return { ...expert, pinned: await isPinned(tx, actor, expert.id) }
}

export async function resolveExpert(tx: Transaction, actor: Actor, id: string, version?: number): Promise<ExpertRevision | null> {
  await checkAccess(tx, actor, null)
  const preset = builtinExpert(id)
  if (preset) return version === undefined || version === preset.version ? revision(preset.id, preset.version, preset, 'builtin', 0) : null
  const head = await loadExpertHead(tx, actor.workspaceId, id, 'FOR SHARE OF expert')
  if (!head?.enabled) return null
  const access = await accessExpert(tx, actor, head.id, version)
  if (!access) return null
  const [config] = await loadConfiguration(tx, actor.workspaceId, head.id, access.version)
  return config ? revision(head.id, access.version, config, access.source, head.availability_generation) : null
}

export class ExpertQueries implements ExpertRepository {
  constructor(private readonly database: Database) {}

  list(actor: Actor): Promise<Expert[]> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      await ensureDefaultExpertCategories(tx, actor.workspaceId)
      const custom = await visibleExpertProfiles(tx, actor)
      const builtins = builtinExperts()
      const assignment = builtins.length ? await builtinAssignment(tx, actor.workspaceId) : undefined
      const presets: ExpertProfile[] = builtins.map(({ instruction, ...expert }) => ({
        ...expert, ...assignment, source: 'builtin', installedVersion: null,
      }))
      const pins = await tx.rows<{ expert_id: number | string }>(
        'SELECT expert_id FROM expert_pins WHERE workspace_id = $1 AND user_id = $2', [actor.workspaceId, actor.userId])
      const pinned = new Set(pins.map(({ expert_id }) => String(expert_id)))
      return [...presets, ...custom]
        .map((expert) => ({ ...expert, pinned: pinned.has(expert.id) }))
    })
  }

  detail(actor: Actor, id: string): Promise<Expert> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      if (builtinExpert(id)) await ensureDefaultExpertCategories(tx, actor.workspaceId)
      return detail(tx, actor, id)
    })
  }

  create(actor: Actor, input: ExpertInput, key?: string, validate?: () => Promise<void>): Promise<Expert> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      const identity = key === undefined ? undefined : requestKey(actor, actor.workspaceId, 'create-expert', key)
      if (identity) {
        const replay = await claimRequest<{ expertId: string }>(tx, identity, input)
        if (replay) return detail(tx, actor, replay.expertId)
      }
      if (builtinExperts().some(({ code }) => code === input.code)) throw new StoreError('EXPERT_CODE_TAKEN', 409)
      await validate?.()
      if (input.folderId || input.category) {
        await lockExpertCategories(tx, actor.workspaceId)
        await ensureDefaultExpertCategories(tx, actor.workspaceId)
      }
      const { folderId, category } = await resolveAssignment(tx, actor, input)
      const config = configuration({ ...input, category })
      // InnoDB checks the current-revision foreign key immediately.
      const id = await insertWithIdentity(tx, `
        INSERT INTO experts (workspace_id, owner_id, code, version, folder_id) VALUES ($1, $2, $3, $4, CAST($5 AS BIGINT))
        ON CONFLICT DO NOTHING
      `, [actor.workspaceId, actor.userId, input.code, tx.engine === 'mysql' ? null : 1, folderId])
      if (id === null) throw new StoreError('EXPERT_CODE_TAKEN', 409)
      await insertRevision(tx, actor.workspaceId, id, 1, config)
      if (tx.engine === 'mysql') {
        await tx.rows('UPDATE experts SET version = 1 WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)', [actor.workspaceId, id])
      }
      if (identity) await recordRequest(tx, identity, { expertId: id })
      return detail(tx, actor, id)
    })
  }

  update(actor: Actor, id: string, patch: ExpertUpdate, validateBindings?: ValidateExpertBindings, reason?: string): Promise<Expert> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      if (builtinExpert(id)) throw new StoreError('FORBIDDEN', 403)
      const changesAssignment = patch.folderId !== undefined || patch.category !== undefined
      if (changesAssignment) {
        await lockExpertCategories(tx, actor.workspaceId)
        await ensureDefaultExpertCategories(tx, actor.workspaceId)
      }
      const head = await requireExpertOwner(tx, actor, id, true)
      const { folderId, category } = changesAssignment ? await resolveAssignment(tx, actor, patch) : head
      const current = requiredRow(await loadConfiguration(tx, actor.workspaceId, head.id, head.version))
      const config = {
        name: patch.name ?? current.name,
        icon: patch.icon ?? current.icon,
        description: patch.description ?? current.description,
        category: current.category,
        instruction: patch.instruction ?? current.instruction,
        skillIds: patch.skillIds ?? current.skillIds,
        pluginIds: patch.pluginIds ?? current.pluginIds,
      }
      const changed = !isDeepStrictEqual(config, current)
      const version = changed ? head.version + 1 : head.version
      const enabled = patch.enabled ?? head.enabled
      const restoring = enabled && !head.enabled
      const generation = head.availability_generation + Number(head.enabled && !enabled)
      if (patch.skillIds || patch.pluginIds || restoring) await validateBindings?.(config)
      if (restoring && validateBindings) await validateListedExpertBindings(tx, actor.workspaceId, head.id, version, validateBindings)
      if (changed) await insertRevision(tx, actor.workspaceId, head.id, version, { ...config, category })
      if (changed || enabled !== head.enabled || folderId !== head.folderId) await tx.rows(`
        UPDATE experts SET version = $3, enabled = $4, folder_id = CAST($5 AS BIGINT), availability_generation = $6
        WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)
      `, [actor.workspaceId, head.id, version, enabled, folderId, generation])
      if (enabled !== head.enabled) await tx.run(`
        INSERT INTO expert_availability_events (workspace_id, expert_id, actor_id, enabled, reason)
        VALUES ($1, CAST($2 AS BIGINT), $3, $4, $5)
      `, [actor.workspaceId, head.id, actor.userId, enabled, reason || null])
      return detail(tx, actor, head.id)
    })
  }

  remove(actor: Actor, id: string): Promise<{ id: string }> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      if (builtinExpert(id)) throw new StoreError('FORBIDDEN', 403)
      if (!expertIdSchema.safeParse(id).success) throw new StoreError('NOT_FOUND', 404)
      const [expert] = await tx.rows<{ owner_id: string; removed_at: Date | null }>(`
        SELECT owner_id, removed_at FROM experts WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT) FOR NO KEY UPDATE
      `, [actor.workspaceId, id])
      if (!expert || (expert.removed_at && expert.owner_id !== actor.userId)) throw new StoreError('NOT_FOUND', 404)
      if (expert.owner_id !== actor.userId) {
        if (!await accessExpert(tx, actor, id)) throw new StoreError('NOT_FOUND', 404)
        throw new StoreError('FORBIDDEN', 403)
      }
      if (!expert.removed_at) {
        const removedAt = tx.engine === 'postgres' ? "(clock_timestamp() AT TIME ZONE 'UTC')" : 'clock_timestamp()'
        await tx.rows(`UPDATE experts SET removed_at = ${removedAt}, folder_id = NULL WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)`,
          [actor.workspaceId, id])
        await tx.rows('DELETE FROM expert_pins WHERE workspace_id = $1 AND expert_id = CAST($2 AS BIGINT)', [actor.workspaceId, id])
      }
      return { id }
    })
  }

  pin(actor: Actor, id: string, pinned: boolean): Promise<Expert> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      // Keep a custom expert visible until its pin mutation commits.
      if (builtinExpert(id)) await ensureDefaultExpertCategories(tx, actor.workspaceId)
      const expert = await loadProfile(tx, actor, id, true)
      const values = [actor.workspaceId, actor.userId, expert.id]
      if (pinned) {
        await tx.rows('INSERT INTO expert_pins (workspace_id, user_id, expert_id) VALUES ($1, $2, CAST($3 AS BIGINT)) ON CONFLICT DO NOTHING', values)
      } else {
        await tx.rows('DELETE FROM expert_pins WHERE (workspace_id, user_id, expert_id) = ($1, $2, CAST($3 AS BIGINT))', values)
      }
      return { ...expert, pinned }
    })
  }

  listMarket(actor: Actor, expertId?: string) {
    return this.database.transaction(tx => listExpertMarket(tx, actor, expertId))
  }

  marketTaxonomy(actor: Actor) {
    return this.database.transaction(tx => listExpertMarketTaxonomy(tx, actor))
  }

  shares(actor: Actor, id: string) {
    return this.database.transaction(tx => expertShares(tx, actor, id))
  }

  publication(actor: Actor, id: string) {
    return this.database.transaction(tx => expertPublication(tx, actor, id))
  }

  setShare(actor: Actor, id: string, input: ExpertShareInput) {
    return this.database.transaction(tx => setExpertShare(tx, actor, id, input))
  }

  setPublication(actor: Actor, id: string, input: ExpertPublicationInput, validateBindings?: ValidateExpertBindings) {
    return this.database.transaction(tx => setExpertPublication(tx, actor, id, input, validateBindings))
  }

  classifyPublication(actor: Actor, id: string, categoryId: string) {
    return this.database.transaction(tx => classifyExpertPublication(tx, actor, id, categoryId))
  }

  setInstallation(actor: Actor, id: string, input: ExpertInstallationInput, validateBindings?: ValidateExpertBindings) {
    return this.database.transaction(tx => setExpertInstallation(tx, actor, id, input, validateBindings))
  }

  disableImpact(actor: Actor, id: string) {
    return this.database.transaction(tx => expertDisableImpact(tx, actor, id))
  }

  listFolders(actor: Actor): Promise<ExpertFolder[]> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      await ensureDefaultExpertCategories(tx, actor.workspaceId)
      const folders = await tx.rows<FolderRow>(`
        SELECT id, name, owner_id, icon, description FROM expert_folders WHERE workspace_id = $1 ORDER BY name_key
      `, [actor.workspaceId])
      return folders.map((folder) => presentFolder(actor, folder))
    })
  }

  detailFolder(actor: Actor, reference: string): Promise<ExpertFolder> {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      return presentFolder(actor, await loadFolder(tx, actor.workspaceId, reference))
    })
  }

  createFolder(actor: Actor, input: ExpertFolderInput): Promise<ExpertFolder> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      await lockExpertCategories(tx, actor.workspaceId)
      await ensureDefaultExpertCategories(tx, actor.workspaceId)
      const folder = await createFolderRow(tx, actor, input)
      if (!folder) throw new StoreError('EXPERT_FOLDER_NAME_TAKEN', 409)
      return presentFolder(actor, folder)
    })
  }

  renameFolder(actor: Actor, id: string, input: ExpertFolderUpdate): Promise<ExpertFolder> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      await lockExpertCategories(tx, actor.workspaceId)
      const folder = presentFolder(actor, await loadFolder(tx, actor.workspaceId, id))
      if (!folder.canManage) throw new StoreError('FORBIDDEN', 403)
      return updateCategory(tx, actor, folder, input)
    })
  }

  removeFolder(actor: Actor, id: string): Promise<{ id: string }> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      await lockExpertCategories(tx, actor.workspaceId)
      const folder = presentFolder(actor, await loadFolder(tx, actor.workspaceId, id))
      if (!folder.canManage) throw new StoreError('FORBIDDEN', 403)
      await tx.rows('UPDATE experts SET folder_id = NULL WHERE workspace_id = $1 AND folder_id = CAST($2 AS BIGINT)',
        [actor.workspaceId, folder.id])
      await tx.rows('DELETE FROM expert_folders WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)', [actor.workspaceId, folder.id])
      return { id: folder.id }
    })
  }

  resolve(actor: Actor, id: string): Promise<ExpertRevision | null> {
    return this.database.transaction((tx) => resolveExpert(tx, actor, id))
  }
}
