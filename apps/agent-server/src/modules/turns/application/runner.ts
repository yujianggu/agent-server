import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { AttachmentService } from '../../attachments/ports/attachment-service.js'
import type { LibraryService } from '../../library/service.js'
import { ProviderFailure, type TurnProvider } from '../ports/turn-provider.js'
import { ServiceError } from '../../../service-error.js'
import type { ConversationRepository } from '../../conversations/ports/conversation-repository.js'
import type { Execution, TurnRepository } from '../ports/turn-repository.js'
import { executionContext } from './context.js'
import { availableModels, validateSelectedModel } from './model-selection.js'
import { createExpertCapabilityCatalog, type ExpertCapabilityCatalog } from '../../experts/application/capabilities.js'

const leaseMs = 20_000
const maxConcurrent = 2
const drainMs = 1_500

export type ReportEvent = (event: string, fields?: { turnId?: string; code?: string; requestId?: string }) => void

export function createRunner(
  store: TurnRepository & Pick<ConversationRepository, 'libraryContext'>,
  provider: TurnProvider, pollMs: number, report: ReportEvent,
  attachments?: AttachmentService, library?: LibraryService, allowLibraryExecution = false,
  expertCapabilities: ExpertCapabilityCatalog = createExpertCapabilityCatalog(),
) {
  const workerId = randomUUID()
  const lifetime = new AbortController()
  const active = new Map<string, { controller: AbortController, result: Promise<void> }>()
  let worker: Promise<void> | undefined
  let closing: Promise<void> | undefined

  async function perform(job: Execution, controller: AbortController) {
    let dispatched = Boolean(job.recovery)
    let fenceLost = false
    let status: 'completed' | 'stopped' | 'failed' = 'completed'
    let code: string | undefined
    let outcome: 'known' | 'unknown' = 'known'
    const heartbeat = new AbortController()
    const keepLease = (async () => {
      while (!heartbeat.signal.aborted) {
        await delay(Math.max(pollMs, 100), undefined, { signal: heartbeat.signal })
        const state = await store.renew(job, leaseMs)
        if (!state) {
          fenceLost = true
          controller.abort()
          return
        }
        if (state === 'stopping') controller.abort()
      }
    })().catch(() => {
      if (heartbeat.signal.aborted) return
      fenceLost = true
      controller.abort()
      report('turn.lease_failed', { turnId: job.turnId })
    })

    try {
      const expert = await store.authorizeExecution(job)
      const guarded = job.librarySpaceId || job.hasLibraryHistory || job.fileRefs.some(({ kind }) => kind === 'library-version')
      if (guarded && (!allowLibraryExecution || !library)) {
        throw new ProviderFailure('LIBRARY_EXECUTION_DISABLED', dispatched ? 'unknown' : 'known')
      }
      const authorizeLibrary = async () => {
        if (!job.hasLibraryHistory || !library) return
        const { refs, spaceId } = await store.libraryContext(job, job.conversationId)
        if (refs.length) await library.prepareRefs(job, refs, spaceId)
      }
      if (job.recovery) await authorizeLibrary()
      const mapping = {
        scope: {
          workspaceId: job.workspaceId, userId: job.userId, username: job.username,
          projectId: job.projectId, projectName: job.projectName, userDisplayName: job.userDisplayName,
        },
        // Existing Codex containers use their original UUID for the state path and lock name.
        conversationId: job.legacyConversationId ?? job.conversationId,
        // Retry uses the same product message but requires a distinct upstream correlation key.
        clientUserMessageId: job.turnId,
        bindTurn: (turnId: string) => store.bindTurn(job, turnId),
        replace: (text: string) => store.replace(job, text),
      }
      if (job.recovery) {
        if (!job.threadId || !provider.reconcile) throw new ProviderFailure('PROVIDER_OUTCOME_UNKNOWN', 'unknown')
        await provider.reconcile({ ...mapping, threadId: job.threadId, providerTurnId: job.recovery.providerTurnId })
      } else {
        const models = job.modelId ? await availableModels(provider) : undefined
        if (models) validateSelectedModel(job.modelId, models)
        const hasCapabilities = expert && (expert.skillIds.length || expert.pluginIds.length)
        const capabilities = hasCapabilities ? await expertCapabilities.resolve(job, expert, job.expertResources) : undefined
        const instruction = [expert?.instruction, capabilities?.instruction].filter(Boolean).join('\n\n') || null
        const { libraryInputs, ...context } = await executionContext(job, attachments, library, instruction)
        await provider.run({
          ...mapping,
          ...context,
          threadId: job.threadId,
          modelId: job.modelId,
          clearExpertInstruction: !expert && job.hasExpertHistory,
          signal: controller.signal,
          bindThread: threadId => store.bindThread(job, threadId),
          beforeDispatch: async () => {
            if (controller.signal.aborted) throw new ProviderFailure('TURN_STOPPED')
            await authorizeLibrary()
            if (hasCapabilities) await expertCapabilities.resolve(job, expert, capabilities?.refs)
            if (controller.signal.aborted) throw new ProviderFailure('TURN_STOPPED')
            await store.beginDispatch(job, libraryInputs, capabilities?.refs)
            dispatched = true
          },
          delta: text => store.delta(job, text),
        })
      }
    } catch (error) {
      if (error instanceof ProviderFailure) {
        code = error.code
        outcome = error.outcome
      } else if (error instanceof ServiceError) {
        code = error.code
        outcome = dispatched ? 'unknown' : 'known'
      } else {
        code = dispatched ? 'PROVIDER_OUTCOME_UNKNOWN' : 'PROVIDER_UNAVAILABLE'
        outcome = dispatched ? 'unknown' : 'known'
      }
      if (code === 'TURN_STOPPED' || (controller.signal.aborted && !dispatched)) {
        status = 'stopped'
        code = undefined
      } else {
        status = 'failed'
        report('turn.execution_failed', { turnId: job.turnId, code })
      }
    } finally {
      heartbeat.abort()
      await keepLease
    }
    if (!fenceLost) await store.finish(job, status, code, outcome)
  }

  async function work() {
    let recoveredAt = 0
    while (!lifetime.signal.aborted) {
      try {
        if (Date.now() - recoveredAt >= 1_000) {
          await store.recover()
          recoveredAt = Date.now()
        }
        while (!lifetime.signal.aborted && active.size < maxConcurrent) {
          const job = await store.claim(workerId, leaseMs)
          if (!job || lifetime.signal.aborted) break
          const controller = new AbortController()
          const result = perform(job, controller)
            .catch(() => report('turn.finish_failed', { turnId: job.turnId }))
            .finally(() => active.delete(job.turnId))
          active.set(job.turnId, { controller, result })
        }
      } catch {
        report('runner.poll_failed')
      }
      await delay(pollMs, undefined, { signal: lifetime.signal }).catch(() => {})
    }
  }

  async function drain() {
    lifetime.abort()
    await worker
    const pending = Promise.all([...active.values()].map(turn => turn.result))
    const timeout = new AbortController()
    try {
      await Promise.race([pending, delay(drainMs, undefined, { signal: timeout.signal })])
    } finally {
      timeout.abort()
    }
    await provider.close?.()
    // The provider close resolves outstanding execution before the shared store is closed.
    await pending
  }

  return {
    start() { worker ??= work() },
    stop(turnId: string) { active.get(turnId)?.controller.abort() },
    close() { return closing ??= drain() },
  }
}
