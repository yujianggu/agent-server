import type { ProjectSkillContext } from '../../managed-skills/skill-change-resolver.js'
import type { SkillInstallLocation } from '../../managed-skills/skill-change-plan.js'
import type { ModelCatalog } from '@agent-server/protocol'

export interface ExecutionScope {
  userId: string
  username: string
  projectId: string
  projectName: string
  userDisplayName?: string
}

export interface SkillNotice {
  skillCode: string
  version: number
  errorCode: string
  retryCount: number
  state: 'unavailable' | 'recovered' | 'native'
  notify: boolean
}

export interface ProviderInput {
  skillNotice?(notice: SkillNotice): Promise<void>
  scope: ExecutionScope
  conversationId: string
  threadId: string | null
  text: string
  userText?: string
  instruction: string | null
  clearExpertInstruction?: boolean
  modelId?: string
  clientUserMessageId: string
  signal: AbortSignal
  bindThread(threadId: string): Promise<void>
  // Server-only callback. A transient execution environment has no persistent location.
  inspectSkills?(location: SkillInstallLocation | null): Promise<void>
  projectSkills?: ProjectSkillContext
  beforeDispatch(verifiedSkillToken?: string | null, verifiedSystemToken?: string | null): Promise<void>
  bindTurn(turnId: string): Promise<void>
  delta(text: string): Promise<void>
  replace(text: string): Promise<void>
}

export interface TurnProvider {
  readonly supportsProjectSkills?: boolean
  readonly simulatedExecution?: boolean
  listModels?(): Promise<ModelCatalog>
  run(input: ProviderInput): Promise<void>
  reconcile?(input: ProviderReconcileInput): Promise<void>
  close?(): Promise<void>
}

export interface ProviderReconcileInput {
  scope: ExecutionScope
  conversationId: string
  threadId: string
  providerTurnId: string | null
  clientUserMessageId: string
  bindTurn(turnId: string): Promise<void>
  replace(text: string): Promise<void>
}

export class ProviderFailure extends Error {
  constructor(readonly code: string, readonly outcome: 'known' | 'unknown' = 'known') {
    super(code)
    this.name = 'ProviderFailure'
  }
}
