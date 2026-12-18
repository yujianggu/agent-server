import { createHash, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import type { MarketKind } from '@agent-server/protocol'
import type { Database, databaseTarget } from './adapters/persistence/database.js'
import { Store } from './adapters/persistence/index.js'
import type { MarketSyncOptions } from './adapters/persistence/market-sync.js'
import { PluginChangeResolver } from './modules/managed-plugins/plugin-change-resolver.js'
import { recordRefresh } from './modules/managed-plugins/plugin-progress.js'
import { confirmPluginCheckout, createPluginCheckout } from './modules/managed-plugins/plugin-checkout.js'
import { PluginRepair } from './modules/managed-plugins/plugin-repair.js'
import { ManagedPluginRepository } from './modules/managed-plugins/repository.js'
import { SkillInstallSync } from './modules/managed-skills/install-sync.js'
import { createManagedGit, createManagedSkills } from './modules/managed-skills/runtime.js'
import { publicGit } from './modules/marketplace/public-git.js'
import { ServiceError } from './service-error.js'

type Directories = { skill_repo_dir: string; plugin_repo_dir: string }

export function marketStoragePath(dataDir: string, target: ReturnType<typeof databaseTarget>) {
  const root = dataDir + '.market-git'
  if (target.engine !== 'sqlite') return root
  if (target.path === ':memory:') return root + '.memory-' + randomUUID()
  return root + '.sqlite-' + createHash('sha256').update(resolve(target.path)).digest('hex')
}

export function createMarketRuntime(database: Database, root: string, paths: Directories, discover?: MarketSyncOptions['discover']) {
  const git = publicGit(root, 'skill', paths.skill_repo_dir)
  const pluginGit = publicGit(root, 'plugin', paths.plugin_repo_dir)
  const officialPlugins = createManagedGit(database, 'plugin', paths.plugin_repo_dir)
  const rootDir = paths.plugin_repo_dir
  const checkouts = checkoutQueue(async (kind, signal, background) => {
    const repository = await (kind === 'skill' ? managedSkills.git() : officialPlugins())
    if (kind !== 'plugin' || !background) return repository.refreshInstalledCheckout(kind, signal)
    // Cleanup can finish after a chat already acknowledged the removal.
    // Remember a missed fetch independently of the per-project receipts.
    try { await repository.refreshInstalledCheckout(kind, signal) }
    catch (error) {
      signal.throwIfAborted()
      await confirmPluginCheckout(rootDir, repository.remote, signal)
      await recordRefresh(rootDir, false)
      throw error
    }
    await recordRefresh(rootDir, true)
  })
  const managedSkills = createManagedSkills(database, paths.skill_repo_dir, git.forInstall, () => checkouts.request('skill'))
  const installedPlugins = new SkillInstallSync(database, officialPlugins, 'plugin', pluginGit.forInstall, () => checkouts.request('plugin'))
  const store = new Store(database, managedSkills.installedSync, undefined, { git, pluginGit, discover }, installedPlugins)
  const repairs = new PluginRepair(database, installedPlugins)
  const pluginChanges = new PluginChangeResolver(database, rootDir, createPluginCheckout(database, rootDir),
    () => checkouts.request('plugin', true), async (scope, targets, signal) => {
      // Every successful write already requested a checkout. Wait for those
      // changes even if another package in this batch could not be repaired.
      try { await repairs.repair(scope, targets, signal) }
      finally { await checkouts.wait('plugin') }
    })
  const managedPlugins = {
    git: officialPlugins, repository: new ManagedPluginRepository(database, installedPlugins), pluginChanges,
    backfillSystemPlugins: (signal: AbortSignal) => repairs.backfill(signal),
  }
  return { store, managedSkills, managedPlugins, installedPlugins,
    refreshInstalledCheckouts: () => Promise.all([checkouts.request('skill'), checkouts.request('plugin')]),
    stopInstalledCheckouts: checkouts.stop,
  }
}


// Never hold up an installation response for a full checkout. Fold changes arriving
// during a refresh into one follow-up read of the latest official binding and branch.
function checkoutQueue(refresh: (kind: MarketKind, signal: AbortSignal, background: boolean) => Promise<void>) {
  const controller = new AbortController()
  const active = new Map<MarketKind, Promise<boolean>>()
  const requested = new Map<MarketKind, boolean>()
  async function drain(kind: MarketKind) {
    let succeeded = false
    while (requested.has(kind) && !controller.signal.aborted) {
      const background = requested.get(kind)!
      requested.delete(kind)
      try {
        await refresh(kind, controller.signal, background)
        succeeded = true
      } catch (error) {
        succeeded = false
        const code = error instanceof ServiceError ? error.code : 'GIT_CHECKOUT_UNAVAILABLE'
        if (!controller.signal.aborted && code !== 'MARKET_OFFICIAL_SOURCE_UNCONFIGURED' && code !== 'MARKET_OFFICIAL_SOURCE_DISABLED') {
          console.warn(JSON.stringify({ event: 'market.checkout_refresh_failed', kind, code }))
        }
      }
    }
    active.delete(kind)
    return succeeded
  }
  async function request(kind: MarketKind, requireSuccess = false) {
    if (controller.signal.aborted) return
    requested.set(kind, !!requested.get(kind) || !requireSuccess)
    const work = active.get(kind) ?? drain(kind)
    active.set(kind, work)
    const succeeded = await work
    if (requireSuccess && !succeeded) throw new ServiceError('GIT_CHECKOUT_UNAVAILABLE', 503)
  }
  async function stop() {
    controller.abort()
    await Promise.all(active.values())
  }
  return { request, stop, wait: (kind: MarketKind) => active.get(kind) }
}
