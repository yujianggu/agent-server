import type { ModelCatalog } from '@agent-server/protocol'

export interface ExecutionScopeNames {
  user: string
  project: string | null
}

export interface ExecutionScope {
  workspaceId: string
  userId: string
  projectId: string | null
  names?: ExecutionScopeNames
}

export interface ProviderInput {
  scope: ExecutionScope
  conversationId: string
  threadId: string | null
  text: string
  instruction: string | null
  clearExpertInstruction?: boolean
  modelId?: string
  clientUserMessageId: string
  signal: AbortSignal
  bindThread(threadId: string): Promise<void>
  beforeDispatch(): Promise<void>
  bindTurn(turnId: string): Promise<void>
  delta(text: string): Promise<void>
  replace(text: string): Promise<void>
}

export interface TurnProvider {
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
