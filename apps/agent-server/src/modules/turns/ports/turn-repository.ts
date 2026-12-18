import type { ContinueInput, FileRef, NewConversationInput, Submission, Turn, TurnPluginNotice, TurnSkillNotice } from '@agent-server/protocol'
import type { Actor } from '../../conversations/ports/conversation-repository.js'
import type { ExpertCapabilityRef } from '../../experts/application/capabilities.js'
import type { ExpertRevision } from '../../experts/ports/expert-repository.js'

export type LibraryInput = { versionId: string; characters: number; digest: string }

export interface Execution extends Actor {
  skillChangeToken?: string | null
  systemSkillChangeToken?: string | null
  pluginChangeToken?: string | null
  systemPluginChangeToken?: string | null
  username: string
  projectId: string
  projectName: string
  projectKind: 'personal' | 'project'
  userDisplayName: string
  conversationId: string
  turnId: string
  userMessageId: string
  threadId: string | null
  modelId?: string
  text: string
  fileRefs: FileRef[]
  librarySpaceId?: string | null
  hasLibraryHistory?: boolean
  previousLibraryInputs?: LibraryInput[]
  expertId: string | null
  hasExpertHistory?: boolean
  expertResources?: ExpertCapabilityRef[]
  workerId: string
  leaseVersion: number
  recovery?: { providerTurnId: string | null }
}

export interface TurnRepository {
  submit(actor: Actor, key: string, input: NewConversationInput | ContinueInput, conversationId?: string, validate?: () => Promise<void>): Promise<Submission>
  claim(workerId: string, leaseMs: number): Promise<Execution | null>
  authorizeExecution(job: Execution): Promise<ExpertRevision | null>
  renew(job: Execution, leaseMs: number): Promise<'running' | 'stopping' | null>
  recover(): Promise<void>
  bindThread(job: Execution, threadId: string): Promise<void>
  pluginNotice(job: Execution, state: TurnPluginNotice['state']): Promise<void>
  skillNotices(job: Execution, notices: readonly TurnSkillNotice[]): Promise<void>
  beginDispatch(job: Execution, libraryInputs?: readonly LibraryInput[], expertResources?: readonly ExpertCapabilityRef[], verifiedSkillToken?: string | null, verifiedSystemToken?: string | null): Promise<void>
  bindTurn(job: Execution, providerTurnId: string): Promise<void>
  delta(job: Execution, text: string): Promise<void>
  replace(job: Execution, text: string): Promise<void>
  finish(job: Execution, status: 'completed' | 'stopped' | 'failed', errorCode?: string, outcome?: 'known' | 'unknown'): Promise<void>
  stop(actor: Actor, id: string, turnId: string): Promise<Turn>
}
