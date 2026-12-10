import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import type { Transaction } from './database.js'
import { resolveLibraryReference } from './library-identity.js'

async function spaceRole(tx: Transaction, actor: Actor, spaceId: string, write: boolean) {
  const id = await resolveLibraryReference(tx, actor.workspaceId, 'space', spaceId)
  const lock = write ? 'FOR UPDATE OF s FOR SHARE OF m, w, u' : 'FOR SHARE OF s, m, w, u'
  const [space] = await tx.rows<{ role: 'owner' | 'member' }>(`
    SELECT m.role
    FROM library_spaces s
    JOIN library_space_memberships m ON (m.workspace_id, m.space_id) = (s.workspace_id, s.id)
    JOIN workspace_memberships w ON (w.workspace_id, w.user_id) = (m.workspace_id, m.user_id)
    JOIN users u ON u.user_id = w.user_id
    WHERE s.workspace_id = $1 AND m.user_id = $2 AND s.id = CAST($3 AS BIGINT)
      AND s.archived_at IS NULL AND m.active AND w.active AND u.active
    ${lock}
  `, [actor.workspaceId, actor.userId, id])
  if (!space) throw new ServiceError('NOT_FOUND', 404)
  return space.role
}

export function authorizeSpace(tx: Transaction, actor: Actor, spaceId: string) {
  return spaceRole(tx, actor, spaceId, false)
}

export async function authorizeSpaceOwner(tx: Transaction, actor: Actor, spaceId: string) {
  if (await spaceRole(tx, actor, spaceId, true) !== 'owner') throw new ServiceError('FORBIDDEN', 403)
}
