import { turnSkillNoticeSchema, type TurnSkillNotice } from '@agent-server/protocol'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { SkillChanges } from '../../managed-skills/skill-change-resolver.js'
import type { AttachmentService } from '../../attachments/ports/attachment-service.js'
import type { LibraryService } from '../../library/service.js'
import { ProviderFailure, type TurnProvider, type ProviderInput, type SkillNotice } from '../ports/turn-provider.js'
import { ServiceError } from '../../../service-error.js'
import type { ConversationRepository } from '../../conversations/ports/conversation-repository.js'
import type { Execution, TurnRepository } from '../ports/turn-repository.js'
import { executionContext } from './context.js'
import { availableModels, validateSelectedModel } from './model-selection.js'
import { createExpertCapabilityCatalog, type ExpertCapabilityCatalog } from '../../experts/application/capabilities.js'

const leaseMs = 20_000
const maxConcurrent = 2
const drainMs = 1_500

export type ReportEvent = (event: string, fields?: {
  turnId?: string; code?: string; requestId?: string
  userId?: string; projectId?: string; conversationId?: string
  skillCode?: string; version?: number; state?: SkillNotice['state']; retryCount?: number; reason?: TurnSkillNotice['reason']
}) => void

const reasons = new Map<string, TurnSkillNotice['reason']>([
  ['SKILL_SOURCE_UNAVAILABLE', 'source'], ['SKILL_INSTALL_FAILED', 'install'], ['SKILL_NOT_FOUND', 'discovery'],
  ['SKILL_SOURCE_INVALID', 'format'], ['SKILL_INVALID', 'format'], ['SKILL_NAME_CONFLICT', 'conflict'],
])

function skillReporter(job: Execution, store: TurnRepository, report: ReportEvent) {
  const { turnId, conversationId, projectId, userId } = job
  const scope = { turnId, conversationId, projectId, userId }
  const sent = new Map<string, string>()
  let pending: TurnSkillNotice[] = []
  let scheduled: NodeJS.Immediate | undefined
  let writing = Promise.resolve()

  // Collect a single skills scan into one short, lease-checked transaction.
  // Do not wait for upstream thread creation, which may fail or block.
  function flush() {
    if (scheduled) clearImmediate(scheduled)
    scheduled = undefined
    if (pending.length) {
      const batch = pending
      pending = []
      writing = writing.then(() => store.skillNotices(job, batch))
        .catch(() => report('turn.skill_notice_failed', scope))
    }
    return writing
  }

  const record: NonNullable<ProviderInput['skillNotice']> = async ({ skillCode, version, state, errorCode, retryCount, notify }) => {
    // Only known codes can reach the diagnostic log, never raw paths or exceptions.
    const code = reasons.has(errorCode) ? errorCode : 'SKILL_NOTICE'
    const reason = state === 'unavailable' ? reasons.get(code) : undefined
    const visible = turnSkillNoticeSchema.safeParse({ skillCode, version, state, ...(reason && { reason }) })
    const safeName = visible.success && !/[\\/]/.test(skillCode)
    report('turn.skill_notice', { ...scope, code, version, retryCount, state, reason,
      skillCode: state === 'native' ? 'native' : safeName ? skillCode : '[redacted]' })
    if (!notify || !visible.success || !safeName) return
    const fingerprint = JSON.stringify([version, state, reason])
    if (sent.get(skillCode) === fingerprint) return
    pending.push(visible.data)
    sent.set(skillCode, fingerprint)
    scheduled ??= setImmediate(flush)
  }
  return { record, flush }
}

export interface PluginChecks {
  inspect(scope: Pick<Execution, 'userId' | 'projectId' | 'projectKind'>,
    tokens: { user: string | null; system: string | null }, signal: AbortSignal): Promise<void>
}

export function createRunner(
  store: TurnRepository & Pick<ConversationRepository, 'libraryContext'>,
  provider: TurnProvider, pollMs: number, report: ReportEvent,
  attachments?: AttachmentService, library?: LibraryService, allowLibraryExecution = false,
  expertCapabilities: ExpertCapabilityCatalog = createExpertCapabilityCatalog(),
  skillChanges?: SkillChanges, pluginChanges?: PluginChecks,
) {
  const workerId = randomUUID()
  const lifetime = new AbortController()
  const active = new Map<string, { controller: AbortController, result: Promise<void> }>()
  let worker: Promise<void> | undefined
  let closing: Promise<void> | undefined

  // A repository check has its own lifetime. It never gates dispatch or supplies provider inputs.
  const checks = new Set<Promise<void>>()
  function checkPlugins(job: Execution) {
    if (!pluginChanges || lifetime.signal.aborted) return
    const { userId, projectId, projectKind, turnId, pluginChangeToken: user, systemPluginChangeToken: system } = job
    if (user === undefined || system === undefined) return
    const task = Promise.resolve()
      .then(() => pluginChanges.inspect({ userId, projectId, projectKind }, { user, system }, lifetime.signal))
      .then(() => 'recovered' as const, () => {
        if (!lifetime.signal.aborted) report('turn.plugin_change_check_failed', { turnId })
        return 'unavailable' as const
      })
      .then(async state => {
        // An account without either marker can drive a machine-wide retry.
        // That background work is unrelated to this conversation.
        if (lifetime.signal.aborted || (!user && !system)) return
        await store.pluginNotice(job, state)
      })
      .catch(() => report('turn.plugin_notice_failed', { turnId }))
      .finally(() => checks.delete(task))
    checks.add(task)
  }

  async function perform(job: Execution, controller: AbortController) {
    const notices = skillReporter(job, store, report)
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
          userId: job.userId, username: job.username,
          projectId: job.projectId, projectName: job.projectName, userDisplayName: job.userDisplayName,
        },
        conversationId: job.conversationId,
        // Retry uses the same product message but requires a distinct upstream correlation key.
        clientUserMessageId: job.turnId,
        bindTurn: (turnId: string) => store.bindTurn(job, turnId),
        replace: (text: string) => store.replace(job, text),
      }
      if (job.recovery) {
        if (!job.threadId || !provider.reconcile) throw new ProviderFailure('PROVIDER_OUTCOME_UNKNOWN', 'unknown')
        await provider.reconcile({ ...mapping, threadId: job.threadId, providerTurnId: job.recovery.providerTurnId })
      } else {
        checkPlugins(job)
        const token = job.skillChangeToken
        const inspectSkills: ProviderInput['inspectSkills'] = skillChanges && token !== undefined
          ? async location => {
            try {
              const plan = await skillChanges.inspect(job, location, token)
              if (plan) report('turn.skill_changes_pending', { turnId: job.turnId })
            } catch {
              report('turn.skill_change_check_failed', { turnId: job.turnId })
            }
          } : undefined
        const models = job.modelId ? await availableModels(provider) : undefined
        if (models) validateSelectedModel(job.modelId, models)
        const hasCapabilities = expert && (expert.skillIds.length || expert.pluginIds.length)
        const projectId = job.projectKind === 'project' ? job.projectId : undefined
        const capabilities = hasCapabilities ? await expertCapabilities.resolve(job, expert, job.expertResources, projectId) : undefined
        const instruction = [expert?.instruction, capabilities?.instruction].filter(Boolean).join('\n\n') || null
        const { libraryInputs, ...context } = await executionContext(job, attachments, library, instruction)
        let boundThread = job.threadId
        const request: ProviderInput = {
          ...mapping,
          ...context,
          userText: job.text,
          inspectSkills,
          skillNotice: notices.record,
          projectSkills: !provider.supportsProjectSkills || token === undefined ? undefined : skillChanges?.forTurn?.(job, token),
          threadId: job.threadId,
          modelId: job.modelId,
          clearExpertInstruction: !expert && job.hasExpertHistory,
          signal: controller.signal,
          bindThread: async threadId => {
            await store.bindThread(job, threadId)
            boundThread = threadId
          },
          beforeDispatch: async (verifiedToken, systemToken) => {
            if (controller.signal.aborted) throw new ProviderFailure('TURN_STOPPED')
            await authorizeLibrary()
            if (hasCapabilities) await expertCapabilities.resolve(job, expert, capabilities?.refs, projectId)
            if (controller.signal.aborted) throw new ProviderFailure('TURN_STOPPED')
            await notices.flush()
            await store.beginDispatch(job, libraryInputs, capabilities?.refs, verifiedToken, systemToken)
            dispatched = true
          },
          delta: text => store.delta(job, text),
        }
        try {
          await provider.run(request)
        } catch (error) {
          // The dispatch transaction did not commit. Reuse a thread already bound by the first attempt.
          if (dispatched || !request.projectSkills || !(error instanceof ServiceError)
            || error.code !== 'SKILL_SELECTION_CHANGED') throw error
          const latest = await request.projectSkills.current()
          await provider.run({ ...request, threadId: boundThread,
            projectSkills: { ...request.projectSkills, claimedToken: latest } })
        }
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
      await notices.flush()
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
    await Promise.all(checks)
  }

  return {
    start() { worker ??= work() },
    stop(turnId: string) { active.get(turnId)?.controller.abort() },
    close() { return closing ??= drain() },
  }
}
