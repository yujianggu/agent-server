import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { idSchema, type Expert, type ExpertFolder, type ExpertFolderInput, type ExpertInput, type ExpertUpdate } from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { builtinExperts } from '../../modules/experts/builtins.js'
import type { ExpertRepository, ExpertRevision, ValidateExpertBindings } from '../../modules/experts/ports/expert-repository.js'
import type { Database, Transaction } from './database.js'
import { builtinAssignment, createFolderRow, ensureDefaultExpertCategories, loadFolder, lockExpertCategories,
  presentFolder, renameCategory, resolveAssignment, type FolderRow } from './expert-categories.js'
import { claimRequest, recordRequest, requestKey } from './idempotency.js'
import { checkAccess, requiredRow, StoreError } from './model.js'

type Configuration = Required<Pick<Expert, 'name' | 'description' | 'category' | 'instruction' | 'skillIds' | 'pluginIds'>>
type Head = Pick<Expert, 'id' | 'code' | 'enabled' | 'version' | 'folderId' | 'category'> & { owner_id: string }
type DirectoryRow = Head & Omit<Configuration, 'instruction'>
type ExpertProfile = Omit<Expert, 'pinned'>
type HeadLock = '' | 'FOR SHARE OF expert' | 'FOR NO KEY UPDATE OF expert'

function present(actor: Actor, { owner_id, ...expert }: DirectoryRow, instruction?: string): ExpertProfile {
  const canManage = owner_id === actor.userId
  return { ...expert, builtin: false, canManage, ...(canManage && instruction !== undefined ? { instruction } : {}) }
}

function builtin(id: string) {
  return builtinExperts().find((expert) => expert.id === id.toLowerCase())
}

function configuration(input: ExpertInput): Configuration {
  return {
    name: input.name, description: input.description ?? '', category: input.category ?? '',
    instruction: input.instruction, skillIds: input.skillIds ?? [], pluginIds: input.pluginIds ?? [],
  }
}

function revision(id: string, version: number, config: Configuration): ExpertRevision {
  const { name, instruction, skillIds, pluginIds } = config
  return { id, name, version, instruction, skillIds, pluginIds }
}

async function loadHead(tx: Transaction, workspaceId: string, id: string, lock: HeadLock = '') {
  const [head] = await tx.rows<Head>(`
    SELECT expert.expert_id AS id, expert.code, expert.enabled, expert.version, expert.owner_id, expert.folder_id AS "folderId",
      COALESCE(folder.name, '') AS category
    FROM experts expert
    LEFT JOIN expert_folders folder ON (folder.workspace_id, folder.folder_id) = (expert.workspace_id, expert.folder_id)
    WHERE expert.workspace_id = $1 AND expert.expert_id = $2 AND expert.removed_at IS NULL ${lock}
  `, [workspaceId, id])
  return head
}

function loadConfiguration(tx: Transaction, workspaceId: string, id: string, version: number) {
  return tx.rows<Configuration>(`
    SELECT name, description, category, instruction, skill_ids AS "skillIds", plugin_ids AS "pluginIds"
    FROM expert_revisions WHERE workspace_id = $1 AND expert_id = $2 AND version = $3
  `, [workspaceId, id, version])
}

async function insertRevision(tx: Transaction, workspaceId: string, id: string, version: number, config: Configuration) {
  await tx.rows(`
    INSERT INTO expert_revisions (workspace_id, expert_id, version, name, description, category, instruction, skill_ids, plugin_ids)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
  `, [workspaceId, id, version, config.name, config.description, config.category, config.instruction, config.skillIds, config.pluginIds])
}

function presentConfiguration(actor: Actor, head: Head, { instruction, ...config }: Configuration) {
  return present(actor, { ...config, ...head }, instruction)
}

async function loadProfile(tx: Transaction, actor: Actor, id: string, lock: HeadLock = ''): Promise<ExpertProfile> {
  const preset = builtin(id)
  if (preset) return { ...preset, ...await builtinAssignment(tx, actor.workspaceId) }
  const head = await loadHead(tx, actor.workspaceId, id, lock)
  if (!head) throw new StoreError('NOT_FOUND', 404)
  const config = requiredRow(await loadConfiguration(tx, actor.workspaceId, id, head.version))
  return presentConfiguration(actor, head, config)
}

async function isPinned(tx: Transaction, actor: Actor, id: string) {
  const rows = await tx.rows('SELECT 1 FROM expert_pins WHERE (workspace_id, user_id, expert_id) = ($1, $2, $3)',
    [actor.workspaceId, actor.userId, id])
  return rows.length > 0
}

async function detail(tx: Transaction, actor: Actor, id: string): Promise<Expert> {
  const expert = await loadProfile(tx, actor, id)
  return { ...expert, pinned: await isPinned(tx, actor, expert.id) }
}

export async function resolveExpert(tx: Transaction, actor: Actor, id: string, version?: number): Promise<ExpertRevision | null> {
  await checkAccess(tx, actor, null)
  const preset = builtin(id)
  if (preset) return version === undefined || version === preset.version ? revision(preset.id, preset.version, preset) : null
  if (!idSchema.safeParse(id).success) return null
  const head = await loadHead(tx, actor.workspaceId, id, 'FOR SHARE OF expert')
  if (!head?.enabled) return null
  const selectedVersion = version ?? head.version
  const [config] = await loadConfiguration(tx, actor.workspaceId, id, selectedVersion)
  return config ? revision(head.id, selectedVersion, config) : null
}

export class ExpertQueries implements ExpertRepository {
  constructor(private readonly database: Database) {}

  list(actor: Actor): Promise<Expert[]> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      await ensureDefaultExpertCategories(tx, actor.workspaceId)
      const custom = await tx.rows<DirectoryRow>(`
        SELECT expert.expert_id AS id, expert.owner_id, expert.code, expert.enabled, expert.version, expert.folder_id AS "folderId",
          config.name, config.description, COALESCE(folder.name, '') AS category, config.skill_ids AS "skillIds", config.plugin_ids AS "pluginIds"
        FROM experts expert JOIN expert_revisions config
          ON (config.workspace_id, config.expert_id, config.version) = (expert.workspace_id, expert.expert_id, expert.version)
        LEFT JOIN expert_folders folder ON (folder.workspace_id, folder.folder_id) = (expert.workspace_id, expert.folder_id)
        WHERE expert.workspace_id = $1 AND expert.removed_at IS NULL ORDER BY expert.code
      `, [actor.workspaceId])
      const assignment = await builtinAssignment(tx, actor.workspaceId)
      const presets = builtinExperts().map(({ instruction, ...expert }) => ({ ...expert, ...assignment }))
      const pins = await tx.rows<{ expert_id: string }>(
        'SELECT expert_id FROM expert_pins WHERE workspace_id = $1 AND user_id = $2', [actor.workspaceId, actor.userId])
      const pinned = new Set(pins.map(({ expert_id }) => expert_id))
      return [...presets, ...custom.map((expert) => present(actor, expert))]
        .map((expert) => ({ ...expert, pinned: pinned.has(expert.id) }))
    })
  }

  detail(actor: Actor, id: string): Promise<Expert> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      if (builtin(id)) await ensureDefaultExpertCategories(tx, actor.workspaceId)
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
      const id = randomUUID()
      const config = configuration({ ...input, category })
      // InnoDB checks the current-revision foreign key immediately.
      const inserted = await tx.run(`
        INSERT INTO experts (workspace_id, expert_id, owner_id, code, version, folder_id) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT DO NOTHING
      `, [actor.workspaceId, id, actor.userId, input.code, tx.engine === 'mysql' ? null : 1, folderId])
      if (!inserted) throw new StoreError('EXPERT_CODE_TAKEN', 409)
      await insertRevision(tx, actor.workspaceId, id, 1, config)
      if (tx.engine === 'mysql') {
        await tx.rows('UPDATE experts SET version = 1 WHERE workspace_id = $1 AND expert_id = $2', [actor.workspaceId, id])
      }
      const head = { id, owner_id: actor.userId, code: input.code, enabled: true, version: 1, folderId, category }
      if (identity) await recordRequest(tx, identity, { expertId: id })
      return { ...presentConfiguration(actor, head, config), pinned: false }
    })
  }

  update(actor: Actor, id: string, patch: ExpertUpdate, validateBindings?: ValidateExpertBindings): Promise<Expert> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      if (builtin(id)) throw new StoreError('FORBIDDEN', 403)
      const changesAssignment = patch.folderId !== undefined || patch.category !== undefined
      if (changesAssignment) {
        await lockExpertCategories(tx, actor.workspaceId)
        await ensureDefaultExpertCategories(tx, actor.workspaceId)
      }
      const head = await loadHead(tx, actor.workspaceId, id, 'FOR NO KEY UPDATE OF expert')
      if (!head) throw new StoreError('NOT_FOUND', 404)
      if (head.owner_id !== actor.userId) throw new StoreError('FORBIDDEN', 403)
      const { folderId, category } = changesAssignment ? await resolveAssignment(tx, actor, patch) : head
      const current = requiredRow(await loadConfiguration(tx, actor.workspaceId, id, head.version))
      const config = {
        name: patch.name ?? current.name,
        description: patch.description ?? current.description,
        category: current.category,
        instruction: patch.instruction ?? current.instruction,
        skillIds: patch.skillIds ?? current.skillIds,
        pluginIds: patch.pluginIds ?? current.pluginIds,
      }
      const changed = !isDeepStrictEqual(config, current)
      const version = changed ? head.version + 1 : head.version
      const enabled = patch.enabled ?? head.enabled
      if (patch.skillIds || patch.pluginIds || (enabled && !head.enabled)) await validateBindings?.(config)
      if (changed) await insertRevision(tx, actor.workspaceId, head.id, version, { ...config, category })
      if (changed || enabled !== head.enabled || folderId !== head.folderId) await tx.rows(`
        UPDATE experts SET version = $3, enabled = $4, folder_id = $5 WHERE workspace_id = $1 AND expert_id = $2
      `, [actor.workspaceId, head.id, version, enabled, folderId])
      return { ...presentConfiguration(actor, { ...head, version, enabled, folderId, category }, config), pinned: await isPinned(tx, actor, head.id) }
    })
  }

  remove(actor: Actor, id: string): Promise<{ id: string }> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      if (builtin(id)) throw new StoreError('FORBIDDEN', 403)
      const [expert] = await tx.rows<{ id: string; owner_id: string; removed_at: Date | null }>(`
        SELECT expert_id AS id, owner_id, removed_at FROM experts WHERE workspace_id = $1 AND expert_id = $2 FOR NO KEY UPDATE
      `, [actor.workspaceId, id])
      if (!expert || (expert.removed_at && expert.owner_id !== actor.userId)) throw new StoreError('NOT_FOUND', 404)
      if (expert.owner_id !== actor.userId) throw new StoreError('FORBIDDEN', 403)
      if (!expert.removed_at) {
        await tx.rows('UPDATE experts SET removed_at = clock_timestamp(), folder_id = NULL WHERE workspace_id = $1 AND expert_id = $2',
          [actor.workspaceId, expert.id])
        await tx.rows('DELETE FROM expert_pins WHERE workspace_id = $1 AND expert_id = $2', [actor.workspaceId, expert.id])
      }
      return { id: expert.id }
    })
  }

  pin(actor: Actor, id: string, pinned: boolean): Promise<Expert> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      // Keep a custom expert visible until its pin mutation commits.
      if (builtin(id)) await ensureDefaultExpertCategories(tx, actor.workspaceId)
      const expert = await loadProfile(tx, actor, id, 'FOR SHARE OF expert')
      const values = [actor.workspaceId, actor.userId, expert.id]
      if (pinned) {
        await tx.rows('INSERT INTO expert_pins (workspace_id, user_id, expert_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', values)
      } else {
        await tx.rows('DELETE FROM expert_pins WHERE (workspace_id, user_id, expert_id) = ($1, $2, $3)', values)
      }
      return { ...expert, pinned }
    })
  }

  listFolders(actor: Actor): Promise<ExpertFolder[]> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      await ensureDefaultExpertCategories(tx, actor.workspaceId)
      const folders = await tx.rows<FolderRow>('SELECT folder_id AS id, name, owner_id FROM expert_folders WHERE workspace_id = $1 ORDER BY name_key',
        [actor.workspaceId])
      return folders.map((folder) => presentFolder(actor, folder))
    })
  }

  createFolder(actor: Actor, input: ExpertFolderInput): Promise<ExpertFolder> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      await lockExpertCategories(tx, actor.workspaceId)
      await ensureDefaultExpertCategories(tx, actor.workspaceId)
      const folder = await createFolderRow(tx, actor, input.name)
      if (!folder) throw new StoreError('EXPERT_FOLDER_NAME_TAKEN', 409)
      return presentFolder(actor, folder)
    })
  }

  renameFolder(actor: Actor, id: string, input: ExpertFolderInput): Promise<ExpertFolder> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      await lockExpertCategories(tx, actor.workspaceId)
      const folder = presentFolder(actor, await loadFolder(tx, actor.workspaceId, id))
      if (!folder.canManage) throw new StoreError('FORBIDDEN', 403)
      return presentFolder(actor, await renameCategory(tx, actor, folder.id, input.name))
    })
  }

  removeFolder(actor: Actor, id: string): Promise<{ id: string }> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      await lockExpertCategories(tx, actor.workspaceId)
      const folder = presentFolder(actor, await loadFolder(tx, actor.workspaceId, id))
      if (!folder.canManage) throw new StoreError('FORBIDDEN', 403)
      await tx.rows('UPDATE experts SET folder_id = NULL WHERE workspace_id = $1 AND folder_id = $2',
        [actor.workspaceId, folder.id])
      await tx.rows('DELETE FROM expert_folders WHERE workspace_id = $1 AND folder_id = $2', [actor.workspaceId, folder.id])
      return { id: folder.id }
    })
  }

  resolve(actor: Actor, id: string): Promise<ExpertRevision | null> {
    return this.database.transaction((tx) => resolveExpert(tx, actor, id))
  }
}
