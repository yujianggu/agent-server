import { pathPart } from './git-path-part.js'
import { managedSkillIdSchema } from '@agent-server/protocol'
import { directoryLabel } from '../../directory-label.js'
import { directoryNameKey } from '../../adapters/persistence/directory-names.js'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { checkAccess } from '../../adapters/persistence/model.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import { lockInstallCatalog } from '../../adapters/persistence/skill-install-git-operations.js'
import { sharedDraftBranch } from './draft-branch.js'

type DraftSpaceRow = { user_id: string; user_path: string; display_name: string }
export type MoveDraftSpace = (branch: string, from: string, to: string, skillIds: string[]) => Promise<void>

export function managedSkillMarketPath(id: string): string {
  return `skills/${managedSkillIdSchema.parse(id)}`
}

export function legacySpacePath(userId: string): string {
  return `skills/${pathPart(userId)}`
}

function legacy(space: Pick<DraftSpaceRow, 'user_id' | 'user_path'>) {
  return space.user_path === legacySpacePath(space.user_id)
}

function choosePath(name: string, occupied: ReadonlyMap<string, number>) {
  const label = directoryLabel(name, '用户').trimEnd()
  const safe = /^(?:\.{1,2}|(?:\.git|git~1)\.*)$/i.test(label) ? '_' + label : label
  const base = `skills/${safe}`
  let candidate = base
  for (let n = 2; occupied.has(directoryNameKey(candidate)); n++) candidate = `${base}-${n}`
  return candidate
}

// Allocate under the catalog lock. Reserve names for older, unmigrated owners
// in creation order so new accounts cannot take a pending migration's destination.
async function allocatedPath(tx: Transaction, actor: Actor, name: string) {
  const spaces = await tx.rows<DraftSpaceRow>(`SELECT d.user_id, d.user_path, u.display_name
    FROM managed_skill_spaces d JOIN users u ON u.user_id = d.user_id ORDER BY d.id`)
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
    const path = choosePath(space.display_name, occupied)
    if (space.user_id === actor.userId) return path
    reserve(oldKey)
    reserve(directoryNameKey(path))
  }
  return choosePath(name, occupied)
}

export async function ensureDraftSpace(tx: Transaction, actor: Actor) {
  const keys = [actor.userId]
  const exists = async () => (await tx.rows('SELECT 1 FROM managed_skill_spaces WHERE user_id = $1', keys)).length > 0
  if (await exists()) return
  await lockInstallCatalog(tx)
  if (await exists()) return
  const [user] = await tx.rows<{ display_name: string }>('SELECT display_name FROM users WHERE user_id = $1', [actor.userId])
  if (!user) throw new Error('Skill author not found')
  const path = await allocatedPath(tx, actor, user.display_name)
  await tx.run(`INSERT INTO managed_skill_spaces (user_id, user_path)
    VALUES ($1, $2)`, [...keys, path])
}

async function migrateSpace(tx: Transaction, actor: Actor, move: MoveDraftSpace) {
  await lockInstallCatalog(tx)
  const [space] = await tx.rows<DraftSpaceRow>(`SELECT d.user_id, d.user_path, u.display_name
    FROM managed_skill_spaces d JOIN users u ON u.user_id = d.user_id
    WHERE d.user_id = $1 FOR UPDATE OF d`, [actor.userId])
  if (!space || !legacy(space)) return
  const to = await allocatedPath(tx, actor, space.display_name)
  const skills = await tx.rows<{ skill_id: string }>(`SELECT skill_id FROM managed_skills
    WHERE owner_user_id = $1 ORDER BY skill_id`, [actor.userId])
  await move(sharedDraftBranch, space.user_path, to, skills.map(skill => skill.skill_id))
  if (to === space.user_path) return
  await tx.run('UPDATE managed_skill_spaces SET user_path = $2 WHERE user_id = $1',
    [actor.userId, to])
}

export async function migrateDraftSpaces(database: Database, move: MoveDraftSpace, actor?: Actor) {
  const candidates = await database.transaction(async tx => {
    if (actor) {
      await checkAccess(tx, actor, null)
      return tx.rows<DraftSpaceRow>(`SELECT user_id, user_path FROM managed_skill_spaces
        WHERE user_id = $1`, [actor.userId])
    }
    return tx.rows<DraftSpaceRow>('SELECT user_id, user_path FROM managed_skill_spaces ORDER BY id')
  })
  for (const row of candidates.filter(legacy)) {
    await database.transaction(tx => migrateSpace(tx, { userId: row.user_id }, move))
  }
}
