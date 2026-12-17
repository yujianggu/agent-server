import type {
  AdminCreateMarketSourceInput, AdminUpdateMarketSourceInput, CreateMarketItemInput, CreateMarketSourceInput, MarketItem, MarketItemPage, MarketItemStatus, MarketItems, MarketKind, MarketSource, SkillMarketItems,
  MarketExclusions, MarketSyncRecord, MarketSyncTask, UpdateMarketItemInput, ManagedSkillSources, RepositoryMarketSource, RepositorySkillInstallation, MarketGitCredential,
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

export interface RepositorySkillInstallations {
  list(actor: Actor, scope: 'user' | 'project', projectId?: string): Promise<RepositorySkillInstallation[]>
  install(actor: Actor, id: string, projectId: string | undefined, replacementToken?: string, expectedVersion?: number): Promise<RepositorySkillInstallation>
  refresh(actor: Actor, id: string, projectId: string | undefined, replacementToken?: string, expectedVersion?: number): Promise<RepositorySkillInstallation>
  sources(actor: Actor, id: string, projectId?: string): Promise<ManagedSkillSources>
  uninstall(actor: Actor, id: string, projectId?: string, expectedCommit?: string): Promise<string>
}

export type OfficialSourceBinding = Pick<RepositoryMarketSource, 'sourceCode' | 'kind' | 'gitProvider' | 'repoUrl'>
export type ReviewedMarketSkill = Pick<MarketItem, 'sourceCode' | 'title' | 'status' | 'repoPath' | 'repoPathType' | 'repoRefType' | 'repoRef'>
  & ({ skillCode: string; expectedVersion?: number | null } | { pluginCode: string | null })

export type MarketItemPatch = UpdateMarketItemInput & { expected?: Extract<ReviewedMarketSkill, { skillCode: string }> }

export type SyncFilter = { page: number; limit: number; status?: string; operator?: string; from?: Date; to?: Date }

export interface MarketSyncOperations {
  enqueue(actor: Actor, code: string, parent?: string, force?: boolean): Promise<MarketSyncTask>
  history(actor: Actor, code: string, filter: SyncFilter): Promise<{ items: MarketSyncTask[]; total: number }>
  record(actor: Actor, code: string, id: string): Promise<MarketSyncRecord>
  exclusions(actor: Actor, code: string): Promise<MarketExclusions>
  exclude(actor: Actor, code: string, skill: string, reason?: string): Promise<{ skillCode: string }>
  include(actor: Actor, code: string, skill: string): Promise<{ skillCode: string }>
  files(actor: Actor, id: string, version?: number): Promise<ManagedSkillSources>
  preview(actor: Actor, sourceCode: string, id: string, version: number): Promise<ManagedSkillSources>
  archive(actor: Actor, id: string, version?: number): Promise<Uint8Array>
  run(signal: AbortSignal, report: (event: string) => void): Promise<void>
}

export interface MarketplaceRepository {
  readonly sourceSync: MarketSyncOperations
  readonly skillInstallations: RepositorySkillInstallations
  readonly pluginInstallations: RepositorySkillInstallations
  installationKind(actor: Actor, reference: string): Promise<MarketKind>
  sources(actor: Actor, kind: MarketKind | undefined, includeDisabled?: boolean, includeCredentialStatus?: boolean): Promise<MarketSource[]>
  officialCredential(actor: Actor, binding: OfficialSourceBinding): Promise<MarketGitCredential>
  items(actor: Actor, query: MarketQuery, includeHidden?: boolean): Promise<MarketItems>
  skillCatalog(actor: Actor, query: SkillCatalogQuery, kind?: MarketKind): Promise<SkillMarketItems>
  skillItemsPage(actor: Actor, query: SkillMarketPageQuery, kind?: MarketKind): Promise<MarketItemPage>
  item(actor: Actor, id: string, includeHidden?: boolean, requiredKind?: MarketKind): Promise<MarketItem>
  createSource(actor: Actor, input: CreateMarketSourceInput | AdminCreateMarketSourceInput): Promise<MarketSource>
  updateSource(actor: Actor, sourceCode: string, input: AdminUpdateMarketSourceInput, scope?: MarketKind | 'allSources'): Promise<MarketSource>
  deleteSource(actor: Actor, sourceCode: string): Promise<string>
  createItem(actor: Actor, input: CreateMarketItemInput, requireActiveSession?: () => Promise<void>): Promise<MarketItem>
  updateItem(actor: Actor, id: string, input: MarketItemPatch, requiredKind?: MarketKind, requireActiveSession?: () => Promise<void>): Promise<MarketItem>
  deleteItem(actor: Actor, id: string, expected: ReviewedMarketSkill): Promise<string>
}
