import type {
  Expert, ExpertDisableImpact, ExpertFolder, ExpertFolderInput, ExpertFolderUpdate, ExpertInput,
  ExpertInstallationInput, ExpertMarketDomain, ExpertMarketEntry,
  ExpertPublication, ExpertPublicationInput, ExpertShareInput, ExpertShares, ExpertUpdate,
} from '@agent-server/protocol'
import type { Actor } from '../../conversations/ports/conversation-repository.js'

export type ExpertRevision = Pick<Expert, 'id' | 'name' | 'version' | 'skillIds' | 'pluginIds' | 'source'> & {
  instruction: string
  availabilityGeneration: number
}

export type ValidateExpertBindings = (bindings: Pick<ExpertRevision, 'skillIds' | 'pluginIds'>) => Promise<void>
export type ExpertMarketListing = Omit<ExpertMarketEntry, 'capabilities'> & Pick<ExpertRevision, 'skillIds' | 'pluginIds'>

export interface ExpertRepository {
  list(actor: Actor): Promise<Expert[]>
  detail(actor: Actor, id: string): Promise<Expert>
  create(actor: Actor, input: ExpertInput, key?: string, validate?: () => Promise<void>): Promise<Expert>
  update(actor: Actor, id: string, patch: ExpertUpdate, validateBindings?: ValidateExpertBindings, reason?: string): Promise<Expert>
  remove(actor: Actor, id: string): Promise<{ id: string }>
  pin(actor: Actor, id: string, pinned: boolean): Promise<Expert>
  listMarket(actor: Actor, expertId?: string): Promise<ExpertMarketListing[]>
  marketTaxonomy(actor: Actor): Promise<ExpertMarketDomain[]>
  shares(actor: Actor, id: string): Promise<ExpertShares>
  setShare(actor: Actor, id: string, input: ExpertShareInput): Promise<ExpertShares>
  publication(actor: Actor, id: string): Promise<ExpertPublication>
  setPublication(actor: Actor, id: string, input: ExpertPublicationInput, validateBindings?: ValidateExpertBindings): Promise<ExpertPublication>
  classifyPublication(actor: Actor, id: string, categoryId: string): Promise<ExpertPublication>
  setInstallation(actor: Actor, id: string, input: ExpertInstallationInput, validateBindings?: ValidateExpertBindings): Promise<{ id: string }>
  disableImpact(actor: Actor, id: string): Promise<ExpertDisableImpact>
  listFolders(actor: Actor): Promise<ExpertFolder[]>
  detailFolder(actor: Actor, reference: string): Promise<ExpertFolder>
  createFolder(actor: Actor, input: ExpertFolderInput): Promise<ExpertFolder>
  renameFolder(actor: Actor, id: string, input: ExpertFolderUpdate): Promise<ExpertFolder>
  removeFolder(actor: Actor, id: string): Promise<{ id: string }>
  resolve(actor: Actor, id: string): Promise<ExpertRevision | null>
}
