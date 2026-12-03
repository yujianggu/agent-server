import type { CreateProjectInput, ProjectDetail, ProjectMembers, ProjectSummary } from '@agent-server/protocol'
import type { LibrarySource } from '../../attachments/ports/attachment-service.js'
import type { Actor } from '../../conversations/ports/conversation-repository.js'

export interface ProjectRepository {
  list(actor: Actor): Promise<ProjectSummary[]>
  detail(actor: Actor, projectId: string): Promise<ProjectDetail>
  create(actor: Actor, key: string, input: CreateProjectInput): Promise<ProjectSummary>
  remove(actor: Actor, projectId: string): Promise<void>
  pin(actor: Actor, projectId: string, pinned: boolean): Promise<ProjectSummary>
  members(actor: Actor, projectId: string): Promise<ProjectMembers>
  addMember(actor: Actor, projectId: string, userId: string): Promise<ProjectMembers>
  sources(actor: Actor, projectId: string): Promise<LibrarySource[]>
  linkSource(actor: Actor, projectId: string, source: LibrarySource): Promise<void>
  catalogItemIds(actor: Actor, projectId: string, itemId?: string): Promise<string[]>
  linkCatalogItem(actor: Actor, projectId: string, itemId: string): Promise<void>
}
