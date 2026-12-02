import type { Conversation, ConversationDetail, ConversationEvent, FileRef, Message, Page, Project, ViewStateInput } from '@agent-server/protocol'

export interface Actor {
  workspaceId: string
  userId: string
}

export interface ConversationQuery {
  view?: 'recent' | 'pinned' | 'project' | 'library-space'
  projectId?: string
  librarySpaceId?: string
  q?: string
  cursor?: string
  limit: number
}

export interface ConversationRepository {
  authorize(actor: Actor, projectId?: string | null, librarySpaceId?: string | null): Promise<void>
  libraryContext(actor: Actor, id: string): Promise<{ spaceId: string | null; refs: FileRef[] }>
  authorizeConversation(actor: Actor, id: string, refs: readonly FileRef[]): Promise<void>
  projects(actor: Actor): Promise<Project[]>
  list(actor: Actor, query: ConversationQuery): Promise<Page<Conversation>>
  detail(actor: Actor, id: string, limit: number): Promise<ConversationDetail>
  messages(actor: Actor, id: string, before: string | undefined, limit: number): Promise<Page<Message>>
  viewState(actor: Actor, id: string, patch: ViewStateInput): Promise<Conversation>
  events(actor: Actor, id: string, after: number): Promise<ConversationEvent[]>
}
