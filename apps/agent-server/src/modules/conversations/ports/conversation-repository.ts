import type { Conversation, ConversationDetail, ConversationEvent, ConversationMessagesPage, FileRef, Page, Project, TurnFeedback, ViewStateInput } from '@agent-server/protocol'

export interface Actor {
  workspaceId: string
  userId: string
}

export interface ConversationQuery {
  view?: 'recent' | 'personal' | 'pinned' | 'project' | 'library-space'
  projectId?: string
  librarySpaceId?: string
  q?: string
  cursor?: string
  limit: number
}

export interface ConversationRepository {
  resolveConversationId(actor: Actor, reference: string): Promise<string>
  authorize(actor: Actor, projectId?: string | null, librarySpaceId?: string | null): Promise<void>
  libraryContext(actor: Actor, id: string): Promise<{ spaceId: string | null; refs: FileRef[] }>
  authorizeConversation(actor: Actor, id: string, refs: readonly FileRef[]): Promise<void>
  personalProject(actor: Actor): Promise<Project>
  projects(actor: Actor): Promise<Project[]>
  list(actor: Actor, query: ConversationQuery): Promise<Page<Conversation>>
  detail(actor: Actor, id: string, limit: number): Promise<ConversationDetail>
  renameConversation(actor: Actor, id: string, title: string): Promise<Conversation>
  deleteConversation(actor: Actor, id: string): Promise<{ id: string }>
  messages(actor: Actor, id: string, before: string | undefined, limit: number): Promise<ConversationMessagesPage>
  viewState(actor: Actor, id: string, patch: ViewStateInput): Promise<Conversation>
  setTurnFeedback(actor: Actor, id: string, turnId: string, feedback: TurnFeedback | null): Promise<{ feedback: TurnFeedback | null }>
  events(actor: Actor, id: string, after: number): Promise<ConversationEvent[]>
}
