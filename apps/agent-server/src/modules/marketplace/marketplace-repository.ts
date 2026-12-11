import type {
  AdminCreateMarketSourceInput, AdminUpdateMarketSourceInput, CreateMarketItemInput, CreateMarketSourceInput, MarketItem, MarketItemPage, MarketItemStatus, MarketItems, MarketKind, MarketSource, SkillMarketItems,
  UpdateMarketItemInput, ManagedSkillSources, RepositoryMarketSource, RepositorySkillInstallation,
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

export type SkillCatalogQuery = Omit<MarketQuery, 'kind' | 'status'>

export type SkillMarketPageQuery = Omit<MarketQuery, 'kind' | 'cursor'> & { page: number }

export type RepositorySkillPackage = { source: RepositoryMarketSource; item: MarketItem }
export type LoadRepositorySkill = (origin: RepositorySkillPackage) => Promise<ManagedSkillSources & { commit: string }>

export interface RepositorySkillInstallations {
  list(actor: Actor, scope: 'user' | 'project', projectId?: string): Promise<RepositorySkillInstallation[]>
  install(actor: Actor, id: string, projectId: string | undefined, load: LoadRepositorySkill): Promise<RepositorySkillInstallation>
  refresh(actor: Actor, id: string, projectId: string | undefined, load: LoadRepositorySkill): Promise<RepositorySkillInstallation>
  sources(actor: Actor, id: string, projectId?: string): Promise<ManagedSkillSources>
  uninstall(actor: Actor, id: string, projectId?: string): Promise<string>
}

export interface MarketplaceRepository {
  readonly skillInstallations: RepositorySkillInstallations
  sources(actor: Actor, kind: MarketKind | undefined, includeDisabled?: boolean): Promise<MarketSource[]>
  items(actor: Actor, query: MarketQuery, includeHidden?: boolean): Promise<MarketItems>
  skillCatalog(actor: Actor, query: SkillCatalogQuery): Promise<SkillMarketItems>
  skillItemsPage(actor: Actor, query: SkillMarketPageQuery): Promise<MarketItemPage>
  item(actor: Actor, id: string, includeHidden?: boolean, requiredKind?: MarketKind): Promise<MarketItem>
  createSource(actor: Actor, input: CreateMarketSourceInput | AdminCreateMarketSourceInput): Promise<MarketSource>
  updateSource(actor: Actor, sourceCode: string, input: AdminUpdateMarketSourceInput, scope?: MarketKind | 'allSources'): Promise<MarketSource>
  deleteSource(actor: Actor, sourceCode: string): Promise<string>
  createItem(actor: Actor, input: CreateMarketItemInput): Promise<MarketItem>
  updateItem(actor: Actor, id: string, input: UpdateMarketItemInput, requiredKind?: MarketKind): Promise<MarketItem>
}
