import type {
  CreateMarketItemInput, CreateMarketSourceInput, MarketItem, MarketItemStatus, MarketItems, MarketKind, MarketSource,
  UpdateMarketItemInput, UpdateMarketSourceInput,
} from '@agent-server/protocol'
import type { Actor } from '../conversations/ports/conversation-repository.js'

export type MarketQuery = {
  kind: MarketKind
  limit: number
  sourceCode?: string
  category?: string
  status?: MarketItemStatus
  q?: string
  cursor?: string
}

export interface MarketplaceRepository {
  sources(actor: Actor, kind: MarketKind, includeDisabled?: boolean): Promise<MarketSource[]>
  items(actor: Actor, query: MarketQuery, includeHidden?: boolean): Promise<MarketItems>
  item(actor: Actor, id: string, includeHidden?: boolean): Promise<MarketItem>
  createSource(actor: Actor, input: CreateMarketSourceInput): Promise<MarketSource>
  updateSource(actor: Actor, sourceCode: string, input: UpdateMarketSourceInput): Promise<MarketSource>
  createItem(actor: Actor, input: CreateMarketItemInput): Promise<MarketItem>
  updateItem(actor: Actor, id: string, input: UpdateMarketItemInput): Promise<MarketItem>
}
