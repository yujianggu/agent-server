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
    INSERT INTO conversations (owner_id, project_id, title, provider_id, default_expert_id, library_space_id)
    VALUES ($1, CAST($2 AS BIGINT), $3, 'codex', $4, CAST($5 AS BIGINT))
  `, [actor.userId, projectId, title, options?.defaultExpertId ?? null, options?.librarySpaceId ?? null])
  if (!id) throw new Error('Expected new conversation ID')
  return id
}
