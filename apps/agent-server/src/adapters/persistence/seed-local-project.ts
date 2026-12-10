import { projectIdSchema, type Project } from '@agent-server/protocol'
import type { Transaction } from './database.js'
import { directoryNameKey } from './directory-names.js'
import { claimRequest, recordRequest, requestKey, requestPayloadHash } from './idempotency.js'
import type { Actor } from './model.js'
import { insertWithIdentity } from './generated-identity.js'

export type LocalProjectSeed = Omit<Project, 'id'> & { id?: string }

async function findOrInsertSeed(tx: Transaction, actor: Actor, seed: LocalProjectSeed) {
  const nameKey = directoryNameKey(seed.name)
  const values = [actor.workspaceId, seed.name, seed.icon ?? null, actor.userId, nameKey]
  if (seed.id !== undefined) {
    // Explicit IDs let fixtures refer to known projects; normal development seeds are generated.
    const id = projectIdSchema.parse(seed.id)
    await tx.run(`
      INSERT INTO projects (workspace_id, name, icon, owner_user_id, directory_owner_id, directory_name_key, id)
      VALUES ($1, $2, $3, $4, $4, $5, CAST($6 AS BIGINT)) ON CONFLICT DO NOTHING
    `, [...values, id])
    return id
  }

  // Remember the generated identity so a deliberately removed seed stays removed after restart.
  const payload = { nameKey }
  const key = requestKey(actor, actor.workspaceId, 'seed-local-project', requestPayloadHash(payload))
  const replay = await claimRequest<{ projectId: string | null }>(tx, key, payload)
  if (replay?.projectId) return replay.projectId
  const id = await insertWithIdentity(tx, `
    INSERT INTO projects (workspace_id, name, icon, owner_user_id, directory_owner_id, directory_name_key)
    VALUES ($1, $2, $3, $4, $4, $5) ON CONFLICT (directory_owner_id, directory_name_key) DO NOTHING
  `, values)
  await recordRequest(tx, key, { projectId: id })
  return id
}

export async function seedLocalProject(tx: Transaction, actor: Actor, seed: LocalProjectSeed): Promise<void> {
  const id = await findOrInsertSeed(tx, actor, seed)
  if (id === null || !seed.icon) return
  await tx.run(`
    UPDATE projects SET icon = $3
    WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT) AND owner_user_id = $4
      AND icon IS NULL AND removed_at IS NULL AND personal_owner_id IS NULL
  `, [actor.workspaceId, id, seed.icon, actor.userId])
}
