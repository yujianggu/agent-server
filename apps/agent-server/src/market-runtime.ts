import { createHash, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import type { Database, databaseTarget } from './adapters/persistence/database.js'
import { Store } from './adapters/persistence/index.js'
import type { MarketSyncOptions } from './adapters/persistence/market-sync.js'
import { ManagedPluginRepository } from './modules/managed-plugins/repository.js'
import { SkillInstallSync } from './modules/managed-skills/install-sync.js'
import { createManagedGit, createManagedSkills } from './modules/managed-skills/runtime.js'
import { publicGit } from './modules/marketplace/public-git.js'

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
  const managedSkills = createManagedSkills(database, paths.skill_repo_dir, git)
  const officialPlugins = createManagedGit(database, 'plugin', paths.plugin_repo_dir)
  const installedPlugins = new SkillInstallSync(database, officialPlugins, 'plugin', pluginGit)
  const store = new Store(database, managedSkills.installedSync, undefined, { git, pluginGit, discover }, installedPlugins)
  const managedPlugins = { git: officialPlugins, repository: new ManagedPluginRepository(database, installedPlugins) }
  return { store, managedSkills, managedPlugins, installedPlugins }
}
