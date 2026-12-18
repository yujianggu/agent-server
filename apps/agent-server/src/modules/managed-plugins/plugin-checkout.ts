import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Database } from '../../adapters/persistence/database.js'
import { ServiceError } from '../../service-error.js'
import { installedPluginBranch } from '../managed-skills/draft-branch.js'
import type { GitSkillFiles } from '../managed-skills/git-repository.js'
import { checkoutReadLease, readCheckoutGit, requireDirectory, requireManagedCheckout } from '../managed-skills/installed-checkout.js'
import { sourceHash } from '../managed-skills/skill-source-digest.js'
import { parseTrees, readTree } from '../managed-skills/skill-source-tree.js'
import { officialRepositoryUrl } from '../marketplace/links.js'
import { pluginBinding, pluginSelection, type PluginPlans, type PluginReference, type PluginScope, type PluginTokens } from './plugin-selection.js'
import { validateManagedPlugin } from './validate-source.js'

export type { PluginPlans, PluginReference, PluginScope, PluginTokens } from './plugin-selection.js'
export interface PluginSource {
  bound?(scope: PluginScope, signal: AbortSignal): Promise<boolean>
  query(scope: PluginScope, tokens: PluginTokens): Promise<PluginPlans>
  verify(scope: PluginScope, plans: readonly PluginReference[], signal: AbortSignal):
    Promise<{ failures: ReadonlyMap<PluginReference, string> }>
}

type Selection = Awaited<ReturnType<typeof pluginSelection>>
const unavailable = 'PLUGIN_SOURCE_UNAVAILABLE'
const invalid = 'PLUGIN_SOURCE_INVALID'

async function checkout(root: string, { repo_url, git_provider }: Selection['binding'], signal: AbortSignal) {
  if (!isAbsolute(root) || !repo_url || !git_provider) throw new Error(unavailable)
  return checkoutAt(root, officialRepositoryUrl(git_provider, repo_url) + '.git', signal)
}

async function checkoutAt(root: string, remote: string, signal: AbortSignal) {
  await requireDirectory(root, true)
  await requireManagedCheckout(root)
  const canonical = await realpath(root)
  const local = (...args: string[]) => readCheckoutGit(canonical, args, signal)
  if (await local('config', '--local', '--get', 'remote.origin.url') !== remote ||
      await local('symbolic-ref', 'HEAD') !== 'refs/heads/' + installedPluginBranch ||
      await local('rev-parse', '--show-toplevel') !== canonical) throw new Error(invalid)
  const head = await local('rev-parse', '--verify', 'HEAD^{commit}')
  const tracking = await local('rev-parse', '--verify', 'refs/remotes/origin/' + installedPluginBranch)
  if (![head, tracking].every(commit => /^[a-f0-9]{40}$/.test(commit))) throw new Error(invalid)
  if (tracking !== head) {
    // An interrupted fetch can leave the branch behind its remote-tracking ref.
    // Permit only the normal refresh to finish that fast-forward. Publication
    // and repair still require an exact match after a successful refresh.
    await local('merge-base', '--is-ancestor', head, tracking)
    throw new ServiceError('PLUGIN_CHECKOUT_BEHIND', 409)
  }
  return { canonical, head }
}

// A failed background fetch may still target a legitimate, behind checkout.
// Never write retry metadata to a different clone or an untrusted directory.
export async function confirmPluginCheckout(root: string, remote: string, signal: AbortSignal) {
  const release = await checkoutReadLease(root, signal)
  try { await checkoutAt(root, remote, signal) }
  catch (error) {
    if (!(error instanceof ServiceError) || error.code !== 'PLUGIN_CHECKOUT_BEHIND') throw error
  } finally { release() }
}

function matches(pin: PluginReference, snapshot: GitSkillFiles) {
  if ((pin.contentHash && pin.contentHash !== sourceHash(snapshot)) ||
      (pin.source === 'repository' && !pin.contentHash)) return false
  const checked = validateManagedPlugin(pin.pluginCode, snapshot, true)
  return pin.packageVersion === checked.packageVersion && pin.packageDigest === checked.packageDigest
    && isDeepStrictEqual(pin.pluginSkills, checked.pluginSkills)
}

function validate(pin: PluginReference, snapshot: GitSkillFiles) {
  // Git creates a placeholder only in otherwise empty folders. Retain any
  // original .gitkeep files whenever the installed digest includes them.
  if (matches(pin, snapshot)) return
  const paths = [...snapshot.files.map(file => file.path), ...snapshot.directories]
  const files = snapshot.files.filter(file => {
    if (file.content || file.executable || !file.path.endsWith('/.gitkeep')) return true
    const prefix = file.path.slice(0, -'.gitkeep'.length)
    return paths.some(other => other !== file.path && other.startsWith(prefix))
  })
  if (files.length === snapshot.files.length || !matches(pin, { ...snapshot, files })) throw new Error(invalid)
}

async function verifyTrees(root: string, head: string, pins: readonly PluginReference[], signal: AbortSignal,
  failures: Map<PluginReference, string>) {
  let trees: ReturnType<typeof parseTrees>
  try {
    const list = await readCheckoutGit(root, ['ls-tree', '-r', '-z', head, '--', ...pins.map(pin => pin.path)], signal)
    trees = parseTrees(list, pins)
  } catch {
    signal.throwIfAborted()
    if (pins.length <= 1) {
      for (const pin of pins) failures.set(pin, unavailable)
      return
    }
    const middle = Math.floor(pins.length / 2)
    await verifyTrees(root, head, pins.slice(0, middle), signal, failures)
    return verifyTrees(root, head, pins.slice(middle), signal, failures)
  }
  for (const pin of pins) {
    signal.throwIfAborted()
    const known = trees.get(pin.path)!
    if (!known.size) {
      failures.set(pin, unavailable)
      continue
    }
    try {
      let directory = root
      for (const segment of pin.path.split('/')) {
        directory = join(directory, segment)
        await requireDirectory(directory)
      }
      validate(pin, await readTree(directory, known, signal))
    } catch (error) {
      signal.throwIfAborted()
      failures.set(pin, (error as NodeJS.ErrnoException).code === 'ENOENT' ? unavailable : invalid)
    }
  }
}

// Use only the re-selected database objects for filesystem access. Keep the
// caller's objects solely as keys for per-installation error reporting.
function currentPins(plans: PluginPlans, pins: readonly PluginReference[]) {
  const key = (pin: PluginReference) => pin.scope + '/' + pin.pluginCode
  const allowed = new Map([...plans.system, ...plans.project].map(pin => [key(pin), pin]))
  const current = new Map<PluginReference, PluginReference>()
  for (const pin of pins) {
    const selected = allowed.get(key(pin))
    if (!selected || !isDeepStrictEqual(selected, pin)) throw new ServiceError('PLUGIN_SELECTION_CHANGED', 409)
    allowed.delete(key(pin))
    current.set(selected, pin)
  }
  return current
}

export function createPluginCheckout(database: Database, root: string): PluginSource {
  return {
    async bound(scope, signal) {
      signal.throwIfAborted()
      if (!isAbsolute(root)) throw new Error(invalid)
      const binding = await pluginBinding(database, scope)
      const release = await checkoutReadLease(root, signal)
      try {
        // Only an absent destination may be initialized. An existing empty
        // directory or a checkout missing .git belongs to someone else.
        try { await lstat(root) }
        catch (error) {
          signal.throwIfAborted()
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
          throw error
        }
        await checkout(root, binding, signal)
        signal.throwIfAborted()
        return true
      } finally { release() }
    },
    async query(scope, tokens) {
      return (await pluginSelection(database, scope, tokens)).plans
    },
    async verify(scope, pins, signal) {
      signal.throwIfAborted()
      const { plans, binding } = await pluginSelection(database, scope)
      const current = currentPins(plans, pins)
      const selected = [...current.keys()].filter(pin => pin.path)
      const failures = new Map<PluginReference, string>()
      if (!current.size) return { failures }
      const release = await checkoutReadLease(root, signal)
      try {
        const { canonical, head } = await checkout(root, binding, signal)
        for (const pin of current.keys()) if (!pin.path) failures.set(pin, invalid)
        for (let i = 0; i < selected.length; i += 64) {
          await verifyTrees(canonical, head, selected.slice(i, i + 64), signal, failures)
        }
      } catch {
        signal.throwIfAborted()
        for (const pin of current.keys()) failures.set(pin, unavailable)
      } finally { release() }
      signal.throwIfAborted()
      return { failures: new Map([...failures].map(([pin, cause]) => [current.get(pin)!, cause])) }
    },
  }
}
