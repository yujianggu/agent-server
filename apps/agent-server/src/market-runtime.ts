import { createHash, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import type { MarketKind } from '@agent-server/protocol'
import type { Database, databaseTarget } from './adapters/persistence/database.js'
import { Store } from './adapters/persistence/index.js'
import type { MarketSyncOptions } from './adapters/persistence/market-sync.js'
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
  const checkouts = checkoutQueue(async (kind, signal) => {
    const repository = await (kind === 'skill' ? managedSkills.git() : officialPlugins())
    await repository.refreshInstalledCheckout(kind, signal)
  })
  const managedSkills = createManagedSkills(database, paths.skill_repo_dir, git.forInstall, () => checkouts.request('skill'))
  const installedPlugins = new SkillInstallSync(database, officialPlugins, 'plugin', pluginGit.forInstall, () => checkouts.request('plugin'))
  const store = new Store(database, managedSkills.installedSync, undefined, { git, pluginGit, discover }, installedPlugins)
  const managedPlugins = { git: officialPlugins, repository: new ManagedPluginRepository(database, installedPlugins) }
  return { store, managedSkills, managedPlugins, installedPlugins,
    refreshInstalledCheckouts: () => Promise.all([checkouts.request('skill'), checkouts.request('plugin')]),
    stopInstalledCheckouts: checkouts.stop,
  }
}


// Never hold up an installation response for a full checkout. Fold changes arriving
// during a refresh into one follow-up read of the latest official binding and branch.
function checkoutQueue(refresh: (kind: MarketKind, signal: AbortSignal) => Promise<void>) {
  const controller = new AbortController()
  const active = new Map<MarketKind, Promise<void>>()
  const requested = new Set<MarketKind>()
  async function drain(kind: MarketKind) {
    while (requested.delete(kind) && !controller.signal.aborted) {
      try {
        await refresh(kind, controller.signal)
      } catch (error) {
        const code = error instanceof ServiceError ? error.code : 'GIT_CHECKOUT_UNAVAILABLE'
        if (!controller.signal.aborted && code !== 'MARKET_OFFICIAL_SOURCE_UNCONFIGURED' && code !== 'MARKET_OFFICIAL_SOURCE_DISABLED') {
          console.warn(JSON.stringify({ event: 'market.checkout_refresh_failed', kind, code }))
        }
      }
    }
    active.delete(kind)
  }
  function request(kind: MarketKind) {
    if (controller.signal.aborted) return Promise.resolve()
    requested.add(kind)
    const running = active.get(kind)
    if (running) return running
    const work = drain(kind)
    active.set(kind, work)
    return work
  }
  async function stop() {
    controller.abort()
    await Promise.all(active.values())
  }
  return { request, stop }
}
