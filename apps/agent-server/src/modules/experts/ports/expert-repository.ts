import type { Expert, ExpertFolder, ExpertFolderInput, ExpertInput, ExpertUpdate } from '@agent-server/protocol'
import type { Actor } from '../../conversations/ports/conversation-repository.js'

export type ExpertRevision = Pick<Expert, 'id' | 'name' | 'version' | 'skillIds' | 'pluginIds'> & { instruction: string }

export type ValidateExpertBindings = (bindings: Pick<ExpertRevision, 'skillIds' | 'pluginIds'>) => Promise<void>

export interface ExpertRepository {
  list(actor: Actor): Promise<Expert[]>
  detail(actor: Actor, id: string): Promise<Expert>
  create(actor: Actor, input: ExpertInput, key?: string, validate?: () => Promise<void>): Promise<Expert>
  update(actor: Actor, id: string, patch: ExpertUpdate, validateBindings?: ValidateExpertBindings): Promise<Expert>
  remove(actor: Actor, id: string): Promise<{ id: string }>
  pin(actor: Actor, id: string, pinned: boolean): Promise<Expert>
  listFolders(actor: Actor): Promise<ExpertFolder[]>
  createFolder(actor: Actor, input: ExpertFolderInput): Promise<ExpertFolder>
  renameFolder(actor: Actor, id: string, input: ExpertFolderInput): Promise<ExpertFolder>
  removeFolder(actor: Actor, id: string): Promise<{ id: string }>
  resolve(actor: Actor, id: string): Promise<ExpertRevision | null>
}
