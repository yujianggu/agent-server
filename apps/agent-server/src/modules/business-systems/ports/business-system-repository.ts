import type { BusinessSystemDirectory } from '@agent-server/protocol'
import type { Actor } from '../../conversations/ports/conversation-repository.js'

export interface BusinessSystemRepository {
  list(actor: Actor): Promise<BusinessSystemDirectory>
}
