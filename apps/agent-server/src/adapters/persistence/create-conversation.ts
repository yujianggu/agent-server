import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { Transaction } from './database.js'
import { insertWithIdentity } from './generated-identity.js'

export async function createConversation(
  tx: Transaction,
  actor: Actor,
  projectId: string,
  title: string,
  options?: { defaultExpertId?: string | null; librarySpaceId: string | null },
): Promise<string> {
  const id = await insertWithIdentity(tx, `
    INSERT INTO conversations (workspace_id, owner_id, project_id, title, provider_id, default_expert_id, library_space_id)
    VALUES ($1, $2, CAST($3 AS BIGINT), $4, 'codex', $5, CAST($6 AS BIGINT))
  `, [actor.workspaceId, actor.userId, projectId, title, options?.defaultExpertId ?? null, options?.librarySpaceId ?? null])
  if (!id) throw new Error('Expected new conversation ID')
  return id
}
