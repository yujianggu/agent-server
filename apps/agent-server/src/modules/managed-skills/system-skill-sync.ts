import { lstat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Database } from '../../adapters/persistence/database.js'
import { systemLinksCurrent, syncSystemLinks } from '../../adapters/providers/codex/system-skill-links.js'
import { ServiceError } from '../../service-error.js'
import { requireDirectory, requireManagedCheckout } from './installed-checkout.js'
import { ManagedSkillRepository } from './repository.js'
import { currentSkillToken, systemSkillOwner } from './resource-changes.js'
import { SkillChangeMarker } from './skill-change-marker.js'
import type { SkillSource } from './skill-source.js'

type Scope = Parameters<SkillSource['acquire']>[0]
type Shared = { token: string | null; targets: ReadonlyMap<string, string> }
const changed = () => new ServiceError('SKILL_SELECTION_CHANGED', 409)
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

function sharedState(root: string) {
  const directory = join(root, '.git', 'agent-server-system')
  return {
    directory,
    async hasCheckout() {
      try {
        await requireDirectory(root)
        await requireManagedCheckout(root)
        return true
      } catch (error) {
        if (missing(error)) return false
        throw error
      }
    },
    async ensureDirectory(create: boolean) {
      try {
        await requireDirectory(root)
        await requireManagedCheckout(root)
        if (create) await mkdir(directory, { mode: 0o700 }).catch(error => {
          if (error.code !== 'EEXIST') throw error
        })
        await requireDirectory(directory, true)
        return true
      } catch (error) {
        if (!create && missing(error)) return false
        throw error
      }
    },
    async hasInventory() {
      try { return (await lstat(join(directory, 'installed.json'))).isFile() }
      catch (error) { if (missing(error)) return false; throw error }
    },
  }
}

// Re-discovery alone must never grant trust to replacement bytes at the same path.
async function entryStamp(targets: Shared['targets']) {
  const stamps = []
  for (const path of targets.values()) {
    const stat = await lstat(join(path, 'SKILL.md'), { bigint: true })
    stamps.push([stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join('/'))
  }
  return stamps.join(',')
}

async function waitFor(work: Promise<unknown>, signal: AbortSignal) {
  signal.throwIfAborted()
  let stop!: () => void
  const cancelled = new Promise<never>((_, reject) => { stop = () => reject(signal.reason) })
  signal.addEventListener('abort', stop, { once: true })
  try { await Promise.race([work, cancelled]) }
  finally { signal.removeEventListener('abort', stop) }
}

// One coordinator per service checkout. All projects can use an unchanged
// generation concurrently. Replacing its links waits for their turns to finish.
export class SystemSkillSync {
  private readonly marker: SkillChangeMarker
  private readonly state: ReturnType<typeof sharedState>
  private readonly readers = new Set<Promise<void>>()
  private preparing?: Promise<void>
  private saved?: Shared & { stamp: string }

  constructor(private readonly database: Database, private readonly root: string,
    private readonly directory: string, private readonly source: SkillSource) {
    this.marker = new SkillChangeMarker(database)
    this.state = sharedState(root)
  }

  private current() {
    return this.database.transaction(tx => currentSkillToken(tx, systemSkillOwner))
  }

  private retain(shared: Shared) {
    let finish!: () => void
    const done = new Promise<void>(resolve => { finish = resolve })
    this.readers.add(done)
    return { token: shared.token, targets: shared.targets, release: () => { if (this.readers.delete(done)) finish() } }
  }

  async acquire(scope: Scope, signal: AbortSignal) {
    while (this.preparing) await waitFor(this.preparing, signal)
    signal.throwIfAborted()
    let unlock!: () => void
    this.preparing = new Promise<void>(resolve => { unlock = resolve })
    try {
      const token = await this.current()
      if (this.saved?.token === token && await this.reusable(this.saved)) {
        return this.retain(this.saved)
      }
      if (this.readers.size) await waitFor(Promise.all(this.readers), signal)
      this.saved = undefined
      const next = await this.prepare(scope, await this.current(), signal)
      this.saved = { ...next, stamp: await entryStamp(next.targets) }
      return this.retain(next)
    } finally {
      this.preparing = undefined
      unlock()
    }
  }

  private async reusable(saved: Shared & { stamp: string }) {
    if (!await systemLinksCurrent(this.root, this.directory, saved.targets)) return false
    if (!saved.targets.size && !await this.state.hasCheckout()) return true
    return !await this.marker.check(this.state, saved.token) && await entryStamp(saved.targets) === saved.stamp
  }

  private async prepare(scope: Scope, token: string | null, signal: AbortSignal): Promise<Shared> {
    const repository = new ManagedSkillRepository(this.database)
    const pins = (await repository.systemChatSkillSources(scope, token)).map(row => row.reference)
    let targets: Shared['targets'] = new Map()
    if (pins.length) {
      if (!this.source.acquireAvailable) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
      const lease = await this.source.acquireAvailable({ ...scope, system: true }, pins, signal)
      try {
        if (lease.failures.size || pins.some(pin => !lease.targets.has(pin.skillCode))) {
          throw new ServiceError('SKILL_SOURCE_INVALID', 422)
        }
        targets = lease.targets
      } finally { lease.release() }
    }
    signal.throwIfAborted()
    if (await this.current() !== token) throw changed()
    const stale = await this.marker.check(this.state, token)
    await syncSystemLinks(this.root, this.directory, targets, signal)
    // No local checkout exists yet on a fresh machine after the last uninstall.
    if (stale && (targets.size || await this.state.hasCheckout())) {
      if (!await this.marker.acknowledge(this.state, systemSkillOwner, token)) throw changed()
    }
    return { token, targets }
  }
}
