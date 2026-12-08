import type { CreateHomeWorkItem, HomeWorkItem } from '@agent-server/protocol'
import type { Actor } from '../conversations/ports/conversation-repository.js'

export interface HomeWorkItemRepository {
  list(actor: Actor): Promise<{ items: HomeWorkItem[] }>
  create(actor: Actor, input: CreateHomeWorkItem, key?: string): Promise<HomeWorkItem>
  complete(actor: Actor, id: string, note: string): Promise<HomeWorkItem>
}
