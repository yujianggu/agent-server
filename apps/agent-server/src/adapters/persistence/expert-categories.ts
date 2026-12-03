import { randomUUID } from 'node:crypto'
import type { ExpertFolder } from '@agent-server/protocol'
import { caseFold } from 'unicode-case-folding'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { Transaction } from './database.js'
import { requiredRow, StoreError } from './model.js'

export type FolderRow = { id: string; name: string; owner_id: string | null }
type Assignment = { folderId: string | null; category: string }

const defaults = [
  { kind: 'engineering', name: '研发协作' },
  { kind: 'quality', name: '质量安全' },
] as const

const unclassified: Assignment = { folderId: null, category: '' }

function folderNameKey(name: string) {
  return caseFold(name.trim().normalize('NFD')).normalize('NFC')
}

export function presentFolder(actor: Actor, { id, name, owner_id }: FolderRow): ExpertFolder {
  return { id, name, canManage: owner_id === null || owner_id === actor.userId }
}

export async function loadFolder(tx: Transaction, workspaceId: string, id: string): Promise<FolderRow> {
  const [folder] = await tx.rows<FolderRow>('SELECT id, name, owner_id FROM expert_folders WHERE workspace_id = $1 AND id = $2',
    [workspaceId, id])
  if (!folder) throw new StoreError('NOT_FOUND', 404)
  return folder
}

export async function createFolderRow(tx: Transaction, actor: Actor, name: string) {
  const [folder] = await tx.rows<FolderRow>(`
    INSERT INTO expert_folders (workspace_id, id, owner_id, name, name_key) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (workspace_id, name_key) DO NOTHING RETURNING id, name, owner_id
  `, [actor.workspaceId, randomUUID(), actor.userId, name, folderNameKey(name)])
  return folder
}

export async function ensureDefaultExpertCategories(tx: Transaction, workspaceId: string) {
  const first = await tx.rows('INSERT INTO expert_category_initializations (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING workspace_id', [workspaceId])
  if (!first.length) return
  for (const { kind, name } of defaults) {
    await tx.rows(`
      INSERT INTO expert_folders (workspace_id, id, name, name_key, default_kind)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (workspace_id, name_key) DO UPDATE SET default_kind = EXCLUDED.default_kind
    `, [workspaceId, randomUUID(), name, folderNameKey(name), kind])
  }
}

export async function builtinAssignment(tx: Transaction, workspaceId: string): Promise<Assignment> {
  const [folder] = await tx.rows<FolderRow>(`
    SELECT id, name FROM expert_folders WHERE workspace_id = $1 AND default_kind = 'engineering'
  `, [workspaceId])
  return folder ? { folderId: folder.id, category: folder.name } : unclassified
}

export async function lockExpertCategories(tx: Transaction, workspaceId: string) {
  // Assignments and category mutations take this lock before locking an expert row.
  await tx.rows('SELECT 1 FROM workspaces WHERE id = $1 FOR NO KEY UPDATE', [workspaceId])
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
    'SELECT id, name, owner_id FROM expert_folders WHERE workspace_id = $1 AND name_key = $2',
    [actor.workspaceId, folderNameKey(name)])
  const folder = existing ?? await createFolderRow(tx, actor, name)
  if (!folder) throw new StoreError('EXPERT_FOLDER_NAME_TAKEN', 409)
  return { folderId: folder.id, category: folder.name }
}

export async function renameCategory(tx: Transaction, actor: Actor, id: string, name: string) {
  try {
    return requiredRow(await tx.rows<FolderRow>(`
      UPDATE expert_folders SET name = $3, name_key = $4 WHERE workspace_id = $1 AND id = $2 RETURNING id, name, owner_id
    `, [actor.workspaceId, id, name, folderNameKey(name)]))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '23505') throw new StoreError('EXPERT_FOLDER_NAME_TAKEN', 409)
    throw error
  }
}

export async function backfillExpertCategoryAssignments(tx: Transaction) {
  const workspaces = await tx.rows<{ id: string }>('SELECT id FROM workspaces')
  for (const { id } of workspaces) await ensureDefaultExpertCategories(tx, id)

  const legacyExperts = await tx.rows<{ id: string; workspace_id: string; owner_id: string; category: string }>(`
    SELECT expert.id, expert.workspace_id, expert.owner_id, revision.category
    FROM experts expert JOIN expert_revisions revision
      ON (revision.workspace_id, revision.expert_id, revision.version) = (expert.workspace_id, expert.id, expert.version)
    WHERE expert.folder_id IS NULL AND expert.removed_at IS NULL AND revision.category <> ''
    ORDER BY expert.workspace_id, expert.id
  `)
  for (const { id, workspace_id, owner_id, category } of legacyExperts) {
    const assignment = await resolveAssignment(tx, { workspaceId: workspace_id, userId: owner_id }, { category })
    await tx.rows('UPDATE experts SET folder_id = $3 WHERE workspace_id = $1 AND id = $2', [workspace_id, id, assignment.folderId])
  }
}
