import { createHash } from 'node:crypto'
import { managedSkillIdSchema } from '@agent-server/protocol'
import { directoryLabel } from '../../directory-label.js'
import { directoryNameKey } from '../../adapters/persistence/directory-names.js'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { checkAccess } from '../../adapters/persistence/model.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'

type DraftSpaceRow = { workspace_id: string; user_id: string; draft_branch: string; user_path: string; display_name: string }
export type MoveDraftSpace = (branch: string, from: string, to: string, skillIds: string[]) => Promise<void>

function pathPart(value: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value) ? value : `~${createHash('sha256').update(value).digest('base64url')}`
}

export function managedSkillMarketPath(workspaceId: string, id: string): string {
  return `skills/${pathPart(workspaceId)}/${managedSkillIdSchema.parse(id)}`
}

export function legacySpacePath(workspaceId: string, userId: string): string {
  return `skills/${pathPart(workspaceId)}/${pathPart(userId)}`
}

function legacy(space: Pick<DraftSpaceRow, 'workspace_id' | 'user_id' | 'user_path'>) {
  return space.user_path === legacySpacePath(space.workspace_id, space.user_id)
}

function choosePath(workspaceId: string, name: string, occupied: ReadonlyMap<string, number>) {
  const label = directoryLabel(name, '用户').trimEnd()
  const safe = /^(?:\.{1,2}|(?:\.git|git~1)\.*)$/i.test(label) ? '_' + label : label
  const base = `skills/${pathPart(workspaceId)}/${safe}`
  let candidate = base
  for (let n = 2; occupied.has(directoryNameKey(candidate)); n++) candidate = `${base}-${n}`
  return candidate
}

// Allocate under the workspace row lock. Reserve names for older, unmigrated owners
// in creation order so new accounts cannot take a pending migration's destination.
async function allocatedPath(tx: Transaction, actor: Actor, name: string) {
  const spaces = await tx.rows<DraftSpaceRow>(`SELECT d.workspace_id, d.user_id, d.draft_branch, d.user_path, u.display_name
    FROM managed_skill_spaces d JOIN users u ON u.user_id = d.user_id WHERE d.workspace_id = $1 ORDER BY d.id`,
  [actor.workspaceId])
  const occupied = new Map<string, number>()
  function reserve(key: string) { occupied.set(key, (occupied.get(key) ?? 0) + 1) }
  for (const space of spaces) reserve(directoryNameKey(space.user_path))
  for (const space of spaces) {
    if (!legacy(space)) {
      if (space.user_id === actor.userId) return space.user_path
      continue
    }
    const oldKey = directoryNameKey(space.user_path)
    const claims = occupied.get(oldKey)!
    if (claims === 1) occupied.delete(oldKey)
    else occupied.set(oldKey, claims - 1)
    const path = choosePath(actor.workspaceId, space.display_name, occupied)
    if (space.user_id === actor.userId) return path
    reserve(oldKey)
    reserve(directoryNameKey(path))
  }
  return choosePath(actor.workspaceId, name, occupied)
}

function lockWorkspace(tx: Transaction, workspaceId: string) {
  return tx.rows('SELECT workspace_id FROM workspaces WHERE workspace_id = $1 FOR NO KEY UPDATE', [workspaceId])
}

export async function ensureDraftSpace(tx: Transaction, actor: Actor, branchCount: number) {
  const keys = [actor.workspaceId, actor.userId]
  const exists = async () => (await tx.rows('SELECT 1 FROM managed_skill_spaces WHERE workspace_id = $1 AND user_id = $2', keys)).length > 0
  if (await exists()) return
  await lockWorkspace(tx, actor.workspaceId)
  if (await exists()) return
  const [user] = await tx.rows<{ display_name: string }>('SELECT display_name FROM users WHERE user_id = $1', [actor.userId])
  if (!user) throw new Error('Skill author not found')
  const hash = createHash('sha256').update(JSON.stringify(keys)).digest()
  const shard = (hash.readUInt32BE() % branchCount) + 1
  const branch = `draft/${String(shard).padStart(2, '0')}`
  const path = await allocatedPath(tx, actor, user.display_name)
  await tx.run(`INSERT INTO managed_skill_spaces (workspace_id, user_id, draft_branch, user_path)
    VALUES ($1, $2, $3, $4)`, [...keys, branch, path])
}

async function migrateSpace(tx: Transaction, actor: Actor, move: MoveDraftSpace) {
  await lockWorkspace(tx, actor.workspaceId)
  const [space] = await tx.rows<DraftSpaceRow>(`SELECT d.workspace_id, d.user_id, d.draft_branch, d.user_path, u.display_name
    FROM managed_skill_spaces d JOIN users u ON u.user_id = d.user_id
    WHERE d.workspace_id = $1 AND d.user_id = $2 FOR UPDATE OF d`, [actor.workspaceId, actor.userId])
  if (!space || !legacy(space)) return
  const to = await allocatedPath(tx, actor, space.display_name)
  const skills = await tx.rows<{ skill_id: string }>(`SELECT skill_id FROM managed_skills
    WHERE workspace_id = $1 AND owner_user_id = $2 ORDER BY skill_id`, [actor.workspaceId, actor.userId])
  await move(space.draft_branch, space.user_path, to, skills.map(skill => skill.skill_id))
  if (to === space.user_path) return
  await tx.run('UPDATE managed_skill_spaces SET user_path = $3 WHERE workspace_id = $1 AND user_id = $2',
    [actor.workspaceId, actor.userId, to])
}

export async function migrateDraftSpaces(database: Database, move: MoveDraftSpace, actor?: Actor) {
  const candidates = await database.transaction(async tx => {
    if (actor) {
      await checkAccess(tx, actor, null)
      return tx.rows<DraftSpaceRow>(`SELECT workspace_id, user_id, user_path FROM managed_skill_spaces
        WHERE workspace_id = $1 AND user_id = $2`, [actor.workspaceId, actor.userId])
    }
    return tx.rows<DraftSpaceRow>('SELECT workspace_id, user_id, user_path FROM managed_skill_spaces ORDER BY id')
  })
  for (const row of candidates.filter(legacy)) {
    await database.transaction(tx => migrateSpace(tx, { workspaceId: row.workspace_id, userId: row.user_id }, move))
  }
}
