import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { RepositoryMarketSource } from '@agent-server/protocol'
import type { Database } from '../../adapters/persistence/database.js'
import { officialRepositoryUrl } from '../marketplace/links.js'
import { installedBranch } from './draft-branch.js'
import { ServiceError } from '../../service-error.js'
import { GitSkillUnavailable, installedSkillPath } from './git-repository.js'
import { systemSkillPath } from './install-paths.js'
import { checkoutReadLease, readCheckoutGit, requireDirectory, requireManagedCheckout } from './installed-checkout.js'
import { ManagedSkillRepository } from './repository.js'
import { compareSkills, hasChanges, type SkillReference } from './skill-change-plan.js'
import { StaleSkillTree, verifySkillTrees, type SkillSourceFailure } from './skill-source-tree.js'

type Scope = { userId: string; projectId: string; projectKind: 'project' | 'personal' }
export type SkillSourceLease = { generation: string; release(): void }
export type AvailableSkills = SkillSourceLease & {
  targets: ReadonlyMap<string, string>
  failures: ReadonlyMap<string, SkillSourceFailure>
}
export interface SkillSource {
  acquireAvailable?(scope: Scope, pins: readonly SkillReference[], signal?: AbortSignal): Promise<AvailableSkills>
  pin(signal?: AbortSignal): Promise<SkillSourceLease>
  acquire(scope: Scope, pins: readonly SkillReference[], signal?: AbortSignal):
    Promise<SkillSourceLease & { targets: ReadonlyMap<string, string> }>
}

type Binding = { username: string; source_code: string; repo_url: string; git_provider: RepositoryMarketSource['gitProvider'] }
const invalid = () => new Error('Invalid installed skill source')

async function resolvePins(database: Database, scope: Scope, pins: readonly SkillReference[],
  failures?: Map<string, SkillSourceFailure>) {
  const projectId = scope.projectKind === 'project' ? scope.projectId : undefined
  const rows = await new ManagedSkillRepository(database).chatSkillSources(scope, projectId)
  const requested = new Set(pins.map(pin => pin.skillCode))
  const selected = rows.filter(row => requested.has(row.reference.skillCode))
  if (hasChanges(compareSkills(null, selected.map(row => row.reference), pins))) throw invalid()
  const [binding] = await database.transaction(tx => tx.rows<Binding>(`
    SELECT u.username, s.source_code, s.repo_url, s.git_provider FROM users u
    LEFT JOIN market_sources s ON s.source_type='official' AND s.kind='skill'
    WHERE u.user_id=$1 AND u.active`, [scope.userId]))
  if (!binding) throw new ServiceError('FORBIDDEN', 403)
  const entries: { reference: SkillReference; path: string }[] = []
  if (!binding.repo_url || !binding.git_provider) {
    if (!failures) throw invalid()
    for (const { reference } of selected) failures.set(reference.skillCode, 'SKILL_SOURCE_UNAVAILABLE')
    return { remote: '', entries }
  }
  const remote = officialRepositoryUrl(binding.git_provider, binding.repo_url) + '.git'
  for (const { reference, sourceCode, systemItemId } of selected) {
    try {
      if (systemItemId) {
        entries.push({ reference, path: systemSkillPath(systemItemId, reference.skillCode, reference.version) })
        continue
      }
      const source = reference.source === 'mine' ? 'mine' : reference.source === 'market' ? binding.source_code : sourceCode
      if (!source || (reference.source !== 'mine' && source === 'mine')) throw invalid()
      const key = reference.skillId ?? 'repo_' + reference.repositoryItemId
      const path = installedSkillPath(binding.username, key, 'v' + reference.version, source, reference.skillCode)
      entries.push({ reference, path })
    } catch (error) {
      if (!failures) throw error
      failures.set(reference.skillCode, 'SKILL_SOURCE_INVALID')
    }
  }
  return { remote, entries }
}

async function readRef(file: string) {
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size > 256) throw invalid()
  return (await readFile(file, 'utf8')).trim()
}

// Normal clones have a loose branch ref. Only packed refs need a Git subprocess.
async function checkoutGeneration(root: string, signal?: AbortSignal) {
  const branch = 'refs/heads/' + installedBranch
  if (await readRef(join(root, '.git/HEAD')) !== 'ref: ' + branch) throw invalid()
  try {
    return await readRef(join(root, '.git', branch))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return readCheckoutGit(root, ['rev-parse', '--verify', 'HEAD^{commit}'], signal)
  }
}

async function pinCheckout(root: string, signal?: AbortSignal): Promise<SkillSourceLease> {
  const release = await checkoutReadLease(root, signal)
  try {
    await requireDirectory(root, true)
    await requireManagedCheckout(root)
    const generation = await checkoutGeneration(root, signal)
    signal?.throwIfAborted()
    if (!/^[a-f0-9]{40}$/.test(generation)) throw invalid()
    return { release, generation }
  } catch (error) {
    release()
    throw error
  }
}

async function verifiedCheckout(root: string, generation: string, remote: string, signal?: AbortSignal) {
  const local = (...args: string[]) => readCheckoutGit(root, args, signal)
  if (await local('config', '--local', '--get', 'remote.origin.url') !== remote ||
      await local('rev-parse', '--verify', 'refs/remotes/origin/' + installedBranch) !== generation) throw invalid()
  return realpath(root)
}

async function resolveTargets(root: string, generation: string, source: Awaited<ReturnType<typeof resolvePins>>, signal?: AbortSignal) {
  const canonical = await verifiedCheckout(root, generation, source.remote, signal)
  const targets = new Map<string, string>()
  const inspected = new Set<string>()
  for (const { reference, path } of source.entries) {
    signal?.throwIfAborted()
    let target = canonical
    for (const segment of path.split('/')) {
      target = join(target, segment)
      if (inspected.has(target)) continue
      await requireDirectory(target)
      inspected.add(target)
    }
    targets.set(reference.skillCode, target)
  }
  await verifySkillTrees(canonical, generation, source.entries, signal)
  return targets
}

const inactive: SkillSourceLease = { generation: '', release() {} }
const unavailable = new Set(['MARKET_OFFICIAL_SOURCE_DISABLED', 'MARKET_OFFICIAL_SOURCE_UNCONFIGURED',
  'MARKET_GIT_KEY_UNAVAILABLE', 'MARKET_GIT_CREDENTIAL_REQUIRED', 'MARKET_GIT_CREDENTIAL_INVALID',
  'MARKET_REPOSITORY_HOST_UNTRUSTED'])

async function availableAtHead(root: string, source: Awaited<ReturnType<typeof resolvePins>>,
  failures: Map<string, SkillSourceFailure>, signal?: AbortSignal): Promise<AvailableSkills> {
  const targets = new Map<string, string>()
  let lease: SkillSourceLease | undefined
  try {
    lease = await pinCheckout(root, signal)
    const canonical = await verifiedCheckout(root, lease.generation, source.remote, signal)
    await verifySkillTrees(canonical, lease.generation, source.entries, signal, { targets, failures })
    signal?.throwIfAborted()
    return { ...lease, targets, failures }
  } catch (error) {
    lease?.release()
    signal?.throwIfAborted()
    const code = (error as NodeJS.ErrnoException).code
    for (const { reference } of source.entries) {
      if (!targets.has(reference.skillCode)) failures.set(reference.skillCode,
        code ? 'SKILL_SOURCE_UNAVAILABLE' : 'SKILL_SOURCE_INVALID')
    }
    return { ...inactive, targets, failures }
  }
}

export function createSkillSource(database: Database, root: string,
  refresh: (signal?: AbortSignal) => Promise<void>): SkillSource {
  if (!isAbsolute(root)) throw invalid()
  return {
    pin: signal => pinCheckout(root, signal),
    async acquireAvailable(scope, pins, signal) {
      for (let attempt = 0; ; attempt++) {
        signal?.throwIfAborted()
        const failures = new Map<string, SkillSourceFailure>()
        // Authorization and pin fences are never downgraded to per-skill failures.
        const source = await resolvePins(database, scope, pins, failures)
        signal?.throwIfAborted()
        if (!source.entries.length) return { ...inactive, targets: new Map(), failures }
        const result = await availableAtHead(root, source, failures, signal)
        if (attempt || !result.failures.size) return result
        result.release()
        try { await refresh(signal) }
        catch (error) {
          signal?.throwIfAborted()
          if (!(error instanceof GitSkillUnavailable || error instanceof ServiceError && unavailable.has(error.code))) throw error
          // The already validated snapshots do not depend on the mutable checkout.
          return result
        }
      }
    },
    async acquire(scope, pins, signal) {
      for (let attempt = 0; ; attempt++) {
        signal?.throwIfAborted()
        const source = await resolvePins(database, scope, pins)
        let lease: SkillSourceLease | undefined
        try {
          lease = await pinCheckout(root, signal)
          const targets = await resolveTargets(root, lease.generation, source, signal)
          signal?.throwIfAborted()
          return { ...lease, targets }
        } catch (error) {
          lease?.release()
          const missing = error instanceof StaleSkillTree || (error as NodeJS.ErrnoException).code === 'ENOENT'
          if (attempt || !missing) throw error
          signal?.throwIfAborted()
          await refresh(signal)
        }
      }
    },
  }
}
