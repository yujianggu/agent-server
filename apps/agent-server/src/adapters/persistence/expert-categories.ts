import { expertFolderIdSchema, idSchema, type ExpertFolder, type ExpertFolderInput, type ExpertFolderUpdate } from '@agent-server/protocol'
import { directoryNameKey } from './directory-names.js'
import { insertWithIdentity, type IdentityRow } from './generated-identity.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { Transaction } from './database.js'
import { StoreError } from './model.js'

export type FolderRow = Pick<ExpertFolder, 'name' | 'icon' | 'description'> & IdentityRow & { owner_id: string | null }
type Assignment = { folderId: string | null; category: string }

export const defaultExpertCategories = [
  { kind: 'engineering', name: '研发协作', icon: 'code', description: '支持研发团队开展架构设计、代码审查和技术协作。' },
  { kind: 'quality', name: '质量安全', icon: 'shield', description: '支持巡检记录整理、质量问题跟踪和安全流程查询。' },
] as const

const unclassified: Assignment = { folderId: null, category: '' }

export function presentFolder(actor: Actor, { owner_id, ...folder }: FolderRow): ExpertFolder {
  return { ...folder, id: String(folder.id), canManage: owner_id === null || owner_id === actor.userId }
}

async function resolveFolderId(tx: Transaction, workspaceId: string, reference: string): Promise<string> {
  if (expertFolderIdSchema.safeParse(reference).success) return reference
  if (!idSchema.safeParse(reference).success) throw new StoreError('NOT_FOUND', 404)
  const [alias] = await tx.rows<IdentityRow>(`SELECT folder_id AS id FROM expert_folder_legacy_ids
    WHERE workspace_id = $1 AND legacy_id = $2`, [workspaceId, reference.toLowerCase()])
  if (!alias) throw new StoreError('NOT_FOUND', 404)
  return String(alias.id)
}

export async function loadFolder(tx: Transaction, workspaceId: string, reference: string): Promise<FolderRow> {
  const id = await resolveFolderId(tx, workspaceId, reference)
  const [folder] = await tx.rows<FolderRow>(`
    SELECT id, name, owner_id, icon, description FROM expert_folders WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)
  `, [workspaceId, id])
  if (!folder) throw new StoreError('NOT_FOUND', 404)
  return folder
}

export async function createFolderRow(tx: Transaction, actor: Actor, { name, icon = 'folder', description = '' }: ExpertFolderInput) {
  const id = await insertWithIdentity(tx, `
    INSERT INTO expert_folders (workspace_id, owner_id, name, name_key, icon, description)
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (workspace_id, name_key) DO NOTHING
  `, [actor.workspaceId, actor.userId, name, directoryNameKey(name), icon, description])
  return id === null ? undefined : { id, name, icon, description, owner_id: actor.userId }
}

export async function ensureDefaultExpertCategories(tx: Transaction, workspaceId: string) {
  const initialized = await tx.rows('SELECT 1 FROM expert_category_initializations WHERE workspace_id = $1', [workspaceId])
  if (initialized.length) return
  // Writers lock the workspace before this FK insert to avoid a shared-to-exclusive lock upgrade on InnoDB.
  await lockExpertCategories(tx, workspaceId)
  const first = await tx.run('INSERT INTO expert_category_initializations (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [workspaceId])
  if (!first) return
  for (const { kind, name, icon, description } of defaultExpertCategories) {
    await tx.rows(`
      INSERT INTO expert_folders (workspace_id, name, name_key, default_kind, icon, description)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (workspace_id, name_key) DO UPDATE SET default_kind = EXCLUDED.default_kind
    `, [workspaceId, name, directoryNameKey(name), kind, icon, description])
  }
}

export async function builtinAssignment(tx: Transaction, workspaceId: string): Promise<Assignment> {
  const [folder] = await tx.rows<Pick<FolderRow, 'id' | 'name'>>(`
    SELECT id, name FROM expert_folders WHERE workspace_id = $1 AND default_kind = 'engineering'
  `, [workspaceId])
  return folder ? { folderId: String(folder.id), category: folder.name } : unclassified
}

export async function lockExpertCategories(tx: Transaction, workspaceId: string) {
  // Assignments and category mutations take this lock before locking an expert row.
  await tx.rows('SELECT 1 FROM workspaces WHERE workspace_id = $1 FOR NO KEY UPDATE', [workspaceId])
}

export async function resolveAssignment(
  tx: Transaction, actor: Actor, { folderId, category }: { folderId?: string | null; category?: string },
): Promise<Assignment> {
  if (folderId !== undefined) {
    if (!folderId) return unclassified
    const folder = await loadFolder(tx, actor.workspaceId, folderId)
    return { folderId: String(folder.id), category: folder.name }
  }
  const name = category?.trim().normalize('NFC')
  if (!name) return unclassified
  const [existing] = await tx.rows<Pick<FolderRow, 'id' | 'name'>>(
    'SELECT id, name FROM expert_folders WHERE workspace_id = $1 AND name_key = $2',
    [actor.workspaceId, directoryNameKey(name)])
  const folder = existing ?? await createFolderRow(tx, actor, { name })
  if (!folder) throw new StoreError('EXPERT_FOLDER_NAME_TAKEN', 409)
  return { folderId: String(folder.id), category: folder.name }
}

export async function updateCategory(tx: Transaction, actor: Actor, folder: ExpertFolder, patch: ExpertFolderUpdate): Promise<ExpertFolder> {
  const { id } = folder
  const { name = folder.name, icon = folder.icon, description = folder.description } = patch
  try {
    await tx.run(`
      UPDATE expert_folders SET name = $3, name_key = $4, icon = $5, description = $6
      WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)
    `, [actor.workspaceId, id, name, directoryNameKey(name), icon, description])
    return { ...folder, name, icon, description }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '23505') throw new StoreError('EXPERT_FOLDER_NAME_TAKEN', 409)
    throw error
  }
}
