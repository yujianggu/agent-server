import { randomUUID } from 'node:crypto'
import type { ExpertFolder } from '@agent-server/protocol'
import { directoryNameKey } from './directory-names.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { Transaction } from './database.js'
import { StoreError } from './model.js'

export type FolderRow = { id: string; name: string; owner_id: string | null }
type Assignment = { folderId: string | null; category: string }

const defaults = [
  { kind: 'engineering', name: '研发协作' },
  { kind: 'quality', name: '质量安全' },
] as const

const unclassified: Assignment = { folderId: null, category: '' }

export function presentFolder(actor: Actor, { id, name, owner_id }: FolderRow): ExpertFolder {
  return { id, name, canManage: owner_id === null || owner_id === actor.userId }
}

export async function loadFolder(tx: Transaction, workspaceId: string, id: string): Promise<FolderRow> {
  const [folder] = await tx.rows<FolderRow>('SELECT folder_id AS id, name, owner_id FROM expert_folders WHERE workspace_id = $1 AND folder_id = $2',
    [workspaceId, id])
  if (!folder) throw new StoreError('NOT_FOUND', 404)
  return folder
}

export async function createFolderRow(tx: Transaction, actor: Actor, name: string) {
  const id = randomUUID()
  const inserted = await tx.run(`
    INSERT INTO expert_folders (workspace_id, folder_id, owner_id, name, name_key) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (workspace_id, name_key) DO NOTHING
  `, [actor.workspaceId, id, actor.userId, name, directoryNameKey(name)])
  return inserted ? { id, name, owner_id: actor.userId } : undefined
}

export async function ensureDefaultExpertCategories(tx: Transaction, workspaceId: string) {
  const initialized = await tx.rows('SELECT 1 FROM expert_category_initializations WHERE workspace_id = $1', [workspaceId])
  if (initialized.length) return
  // Writers lock the workspace before this FK insert to avoid a shared-to-exclusive lock upgrade on InnoDB.
  await lockExpertCategories(tx, workspaceId)
  const first = await tx.run('INSERT INTO expert_category_initializations (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [workspaceId])
  if (!first) return
  for (const { kind, name } of defaults) {
    await tx.rows(`
      INSERT INTO expert_folders (workspace_id, folder_id, name, name_key, default_kind)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (workspace_id, name_key) DO UPDATE SET default_kind = EXCLUDED.default_kind
    `, [workspaceId, randomUUID(), name, directoryNameKey(name), kind])
  }
}

export async function builtinAssignment(tx: Transaction, workspaceId: string): Promise<Assignment> {
  const [folder] = await tx.rows<FolderRow>(`
    SELECT folder_id AS id, name FROM expert_folders WHERE workspace_id = $1 AND default_kind = 'engineering'
  `, [workspaceId])
  return folder ? { folderId: folder.id, category: folder.name } : unclassified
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
    return { folderId: folder.id, category: folder.name }
  }
  const name = category?.trim().normalize('NFC')
  if (!name) return unclassified
  const [existing] = await tx.rows<FolderRow>(
    'SELECT folder_id AS id, name, owner_id FROM expert_folders WHERE workspace_id = $1 AND name_key = $2',
    [actor.workspaceId, directoryNameKey(name)])
  const folder = existing ?? await createFolderRow(tx, actor, name)
  if (!folder) throw new StoreError('EXPERT_FOLDER_NAME_TAKEN', 409)
  return { folderId: folder.id, category: folder.name }
}

export async function renameCategory(tx: Transaction, actor: Actor, id: string, name: string) {
  try {
    await tx.rows(`
      UPDATE expert_folders SET name = $3, name_key = $4 WHERE workspace_id = $1 AND folder_id = $2
    `, [actor.workspaceId, id, name, directoryNameKey(name)])
    return await loadFolder(tx, actor.workspaceId, id)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '23505') throw new StoreError('EXPERT_FOLDER_NAME_TAKEN', 409)
    throw error
  }
}
