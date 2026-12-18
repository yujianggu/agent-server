import { isAbsolute } from 'node:path'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { checkAccess, lockActiveProject } from '../../adapters/persistence/model.js'
import { ServiceError } from '../../service-error.js'
import { currentResourceToken, systemResourceOwner } from '../managed-skills/resource-changes.js'
import type { PluginPlans, PluginReference, PluginScope, PluginSource, PluginTokens } from './plugin-checkout.js'
import {
  nextRetry, ownerRefreshed, pendingRefresh, progressState, readRetries, recordRefresh, referenceKey, revokeProgress,
  saveProgress, waitingForRetry,
} from './plugin-progress.js'

type Repair = (scope: PluginScope, failed: readonly PluginReference[], signal: AbortSignal) => Promise<void>
type Failures = ReadonlyMap<PluginReference, string>
type Retry = ReturnType<typeof nextRetry>
const unavailable = () => new ServiceError('PLUGIN_SOURCE_UNAVAILABLE', 503)
const changed = () => new ServiceError('PLUGIN_SELECTION_CHANGED', 409)
const same = (a: PluginTokens, b: PluginTokens) => a.system === b.system && a.user === b.user

async function current(tx: Transaction, scope: PluginScope): Promise<PluginTokens> {
  // Fence even the very first installation (there may be no token row to lock).
  await tx.rows('SELECT id FROM schema_migrations FOR SHARE')
  await checkAccess(tx, scope, null)
  await lockActiveProject(tx, scope, scope.projectId)
  return {
    system: await currentResourceToken(tx, systemResourceOwner, 'plugin', true),
    user: await currentResourceToken(tx, scope.userId, 'plugin', true),
  }
}

function result(pins: readonly PluginReference[], failures: Failures, retries: Map<string, Retry>) {
  const verified: PluginReference[] = []
  const errors: Retry[] = []
  for (const pin of pins) {
    if (failures.has(pin)) errors.push(retries.get(referenceKey(pin))!)
    else verified.push(pin)
  }
  return { verified, errors }
}

// This service checks the server's checkout only. Nothing is linked into a
// provider directory, loaded into a conversation, or sent to the model.
export class PluginChangeResolver {
  private readonly pending = new Map<string, Promise<void>>()
  private readonly refreshing = new Map<string, Promise<void>>()
  // Also covers failed initial clones, where no safe Git directory exists yet.
  private readonly deferred = new Map<string, Retry>()

  constructor(private readonly database: Database, private readonly root: string, private readonly source: PluginSource,
    private readonly refresh: (signal: AbortSignal) => Promise<void>, private readonly repair: Repair) {
    if (!isAbsolute(root)) throw new Error('Invalid plugin checkout')
  }

  async inspect(scope: PluginScope, tokens: PluginTokens, signal: AbortSignal) {
    signal.throwIfAborted()
    const key = JSON.stringify([scope.userId, scope.projectId, scope.projectKind, tokens.system, tokens.user])
    const pending = this.pending.get(key)
    if (pending) return pending
    const work = this.inspectCurrent(scope, tokens, signal)
    this.pending.set(key, work)
    try { await work }
    finally { this.pending.delete(key) }
  }

  private async inspectCurrent(scope: PluginScope, claimed: PluginTokens, signal: AbortSignal) {
    try { await this.inspectOnce(scope, claimed, signal) }
    catch (error) {
      if (!(error instanceof ServiceError) || error.code !== 'PLUGIN_SELECTION_CHANGED') throw error
      signal.throwIfAborted()
      const latest = await this.database.transaction(tx => current(tx, scope))
      await this.inspectOnce(scope, latest, signal)
    }
  }

  private async beforeRefresh(scope: PluginScope, signal: AbortSignal) {
    try { return await this.source.bound?.(scope, signal) !== false }
    catch (error) {
      if (error instanceof ServiceError && error.code === 'PLUGIN_CHECKOUT_BEHIND') return 'behind'
      throw error
    }
  }

  private async refreshBranch(scope: PluginScope, tokens: PluginTokens, prior: Retry | undefined, signal: AbortSignal) {
    if (prior && waitingForRetry(prior)) throw unavailable()
    signal.throwIfAborted()
    // Projects can share a full-branch fetch, but a fetch started before a
    // new removal cannot prove that the newer remote change was seen.
    const key = JSON.stringify([scope.userId, tokens.system, tokens.user, prior?.key])
    const pending = this.refreshing.get(key)
    if (pending) return pending
    const work = this.fetchBranch(scope, prior, signal)
    this.refreshing.set(key, work)
    try { await work }
    finally { this.refreshing.delete(key) }
  }

  private async fetchBranch(scope: PluginScope, prior: Retry | undefined, signal: AbortSignal) {
    try { await this.refresh(signal) }
    catch (error) {
      signal.throwIfAborted()
      if (await this.beforeRefresh(scope, signal)) await recordRefresh(this.root, false, prior ?? null)
      throw error
    }
    if (await this.source.bound?.(scope, signal) === false) throw unavailable()
    if (prior) await recordRefresh(this.root, true, prior)
  }

  private async withCurrent(scope: PluginScope, tokens: PluginTokens, signal: AbortSignal, action: () => Promise<void>) {
    await this.database.transaction(async tx => {
      if (!same(tokens, await current(tx, scope))) throw changed()
      signal.throwIfAborted()
      await action()
    })
  }

  private async inspectOnce(scope: PluginScope, tokens: PluginTokens, signal: AbortSignal) {
    signal.throwIfAborted()
    const plans = await this.source.query(scope, tokens)
    const pins = [...plans.system, ...plans.project]
    if (!pins.length && !tokens.system && !tokens.user) {
      // Even an empty account may be the first authorized chat after a
      // background failure. Avoid Git when the checkout has no retry due.
      const prior = await pendingRefresh(this.root)
      if (prior && !waitingForRetry(prior) && await this.beforeRefresh(scope, signal)) {
        await this.refreshBranch(scope, tokens, prior, signal)
      }
      return
    }
    // A previous confirmation is not evidence that bytes at a path are still the same.
    const first = pins.length ? await this.source.verify(scope, pins, signal) : { failures: new Map<PluginReference, string>() }
    const bound = pins.length && !first.failures.size ? true : await this.beforeRefresh(scope, signal)
    if (!bound && !pins.length) return
    const state = await this.refreshState(scope, tokens, plans, bound, signal).catch(async error => {
      if (first.failures.size && await this.beforeRefresh(scope, signal)) {
        await this.withCurrent(scope, tokens, signal, async () => {
          if (plans.system.some(pin => first.failures.has(pin))) await revokeProgress(this.root)
          if (plans.project.some(pin => first.failures.has(pin))) await revokeProgress(this.root, scope)
        })
      }
      throw error
    })
    if (!first.failures.size && state.current) return
    const { failures, retries } = await this.verify(scope, pins, first.failures, state.refreshed, signal)
    if (failures.size && await this.source.bound?.(scope, signal) === false) throw unavailable()
    const system = result(plans.system, failures, retries)
    const project = result(plans.project, failures, retries)
    await this.withCurrent(scope, tokens, signal, async () => {
      await saveProgress(this.root, undefined, tokens.system, system.verified, system.errors)
      await saveProgress(this.root, scope, tokens.user, project.verified, project.errors)
      if (state.refreshed && tokens.user) await ownerRefreshed(this.root, scope.userId, tokens.user, true)
    })
    if (failures.size) throw unavailable()
  }

  private async refreshState(scope: PluginScope, tokens: PluginTokens, plans: PluginPlans, bound: boolean | 'behind',
    signal: AbortSignal) {
    if (!bound) return { current: false, refreshed: false }
    const [system, project, prior] = await Promise.all([
      progressState(this.root, undefined, tokens.system, plans.system),
      progressState(this.root, scope, tokens.user, plans.project), pendingRefresh(this.root),
    ])
    const removed = system.removed || (project.removed && tokens.user && !await ownerRefreshed(this.root, scope.userId, tokens.user))
    if (!prior && bound !== 'behind' && !removed) return { current: system.current && project.current, refreshed: false }
    await this.refreshBranch(scope, tokens, prior, signal)
    signal.throwIfAborted()
    return { current: false, refreshed: true }
  }

  private async verify(scope: PluginScope, pins: readonly PluginReference[], first: Failures, refreshed: boolean, signal: AbortSignal) {
    const checked = refreshed && pins.length ? (await this.source.verify(scope, pins, signal)).failures : first
    const failed = checked.size ? await this.retry(scope, pins, checked, signal, refreshed) : { failures: checked }
    const retries = new Map<string, Retry>()
    for (const pin of pins) {
      const key = referenceKey(pin)
      if (!failed.failures.has(pin)) {
        this.deferred.delete(key)
        continue
      }
      const prior = this.deferred.get(key)
      const record = prior && waitingForRetry(prior) ? prior : nextRetry(key, prior)
      retries.set(key, record)
      this.deferred.set(key, record)
    }
    while (this.deferred.size > 1024) this.deferred.delete(this.deferred.keys().next().value!)
    return { failures: failed.failures, retries }
  }

  private async retry(scope: PluginScope, pins: readonly PluginReference[], failures: Failures, signal: AbortSignal, alreadyRefreshed: boolean) {
    const bound = await this.beforeRefresh(scope, signal)
    const saved = bound === false ? new Map<string, Retry>()
      : new Map([...await readRetries(this.root), ...await readRetries(this.root, scope)])
    const due = (pin: PluginReference) => {
      const key = referenceKey(pin)
      const prior = this.deferred.get(key) ?? saved.get(key)
      if (prior) this.deferred.set(key, prior)
      return !prior || !waitingForRetry(prior)
    }
    if (![...failures.keys()].filter(due).length) return { failures }
    signal.throwIfAborted()
    try { if (!alreadyRefreshed) await this.refresh(signal) }
    catch {
      signal.throwIfAborted()
      // A dirty or unavailable checkout is not evidence of a missing remote tree.
      return { failures }
    }
    const refreshed = alreadyRefreshed ? { failures } : await this.source.verify(scope, pins, signal)
    const repair = [...refreshed.failures.keys()].filter(due)
    if (!repair.length || await this.source.bound?.(scope, signal) === false) return refreshed
    signal.throwIfAborted()
    try { await this.repair(scope, repair, signal) }
    catch (error) {
      signal.throwIfAborted()
      if (error instanceof ServiceError && ['PLUGIN_SELECTION_CHANGED', 'FORBIDDEN'].includes(error.code)) throw error
      // A partial failure still needs fresh evidence for the recovered pins.
    }
    return this.source.verify(scope, pins, signal)
  }
}
