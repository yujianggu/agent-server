import type { Database } from '../../adapters/persistence/database.js'
import type { ManagedSkillRepository } from './repository.js'
import { currentSkillToken } from './resource-changes.js'
import { SkillChangeMarker } from './skill-change-marker.js'
import { compareSkills, hasChanges, type SkillChangePlan, type SkillReference, type SkillInstallLocation } from './skill-change-plan.js'

import { SystemSkillSync } from './system-skill-sync.js'
import type { SkillSource } from './skill-source.js'

export interface RecoveryOptions {
  defer(pin: SkillReference): boolean
  // Already verified immutable targets in this same project's unchanged generation.
  reuse?: ReadonlyMap<string, string>
}

export interface ProjectSkillContext {
  root: string
  claimedToken: string | null
  system?: { acquire(signal: AbortSignal): ReturnType<SystemSkillSync['acquire']> }
  check(location: SkillInstallLocation, token: string | null): Promise<boolean>
  current(): Promise<string | null>
  pin: SkillSource['pin']
  resolve(location: SkillInstallLocation, token: string | null, signal: AbortSignal, recovery?: RecoveryOptions): Promise<{
    expected?: readonly SkillReference[]
    failures?: ReadonlyMap<string, string>
    immutable?: boolean
    plan: SkillChangePlan
    targets: ReadonlyMap<string, string>
    generation: string
    release(): void
  }>
  confirm(location: SkillInstallLocation, token: string | null): Promise<boolean>
}

export type SkillChanges = Pick<SkillChangeResolver, 'inspect'> & Partial<Pick<SkillChangeResolver, 'forTurn'>>

interface ChatScope {
  userId: string
  projectId: string
  projectKind: 'personal' | 'project'
}

export class SkillChangeResolver {
  private readonly marker: SkillChangeMarker
  private readonly shared?: SystemSkillSync

  constructor(private readonly database: Database, private readonly repository: Pick<ManagedSkillRepository, 'effectiveChatSkills'>,
    private readonly local?: { root: string; source: SkillSource; systemDirectory?: string }) {
    this.marker = new SkillChangeMarker(database)
    if (local?.systemDirectory) {
      this.shared = new SystemSkillSync(database, local.root, local.systemDirectory, local.source)
    }
  }

  private async current(userId: string) {
    return this.database.transaction(tx => currentSkillToken(tx, userId))
  }

  // Only the server can select pins. A provider never gets repository credentials or a caller-controlled source path.
  forTurn(scope: ChatScope, claimedToken: string | null): ProjectSkillContext | undefined {
    if (!this.local) return
    const { root, source } = this.local
    const { userId } = scope
    const projectId = scope.projectKind === 'project' ? scope.projectId : undefined
    const shared = this.shared
    return {
      root, claimedToken,
      system: shared && { acquire: signal => shared.acquire(scope, signal) },
      check: (location, token) => this.marker.check(location, token),
      current: () => this.current(userId),
      pin: signal => source.pin(signal),
      resolve: async (location, token, signal, recovery) => {
        const expected = await this.repository.effectiveChatSkills({ userId }, projectId, token)
        const installed = await location.listInstalledSkills(expected, { repair: true })
        signal.throwIfAborted()
        const targets = new Map<string, string>()
        const selected = expected.filter(pin => {
          if (recovery?.defer(pin)) return false
          const verified = recovery?.reuse?.get(pin.skillCode)
          if (verified) targets.set(pin.skillCode, verified)
          return !verified
        })
        const lease = selected.length ? await (source.acquireAvailable?.(scope, selected, signal)
          ?? source.acquire(scope, selected, signal)) : undefined
        try {
          const failures = lease && 'failures' in lease ? lease.failures as ReadonlyMap<string, string> : undefined
          if (lease) for (const [code, path] of lease.targets) targets.set(code, path)
          if (selected.some(pin => !targets.has(pin.skillCode) && !failures?.has(pin.skillCode))) {
            throw new Error('Incomplete verified skill selection')
          }
          const plan = compareSkills(token, expected.filter(pin => targets.has(pin.skillCode)), installed)
          const immutable = !!source.acquireAvailable
          return { expected, plan, targets, failures, immutable, generation: lease?.generation ?? '',
            release: () => { if (!immutable) lease?.release() } }
        } catch (error) {
          if (!source.acquireAvailable) lease?.release()
          throw error
        } finally {
          // Published version directories remain valid across future Git refreshes.
          if (source.acquireAvailable) lease?.release()
        }
      },
      confirm: (location, token) => this.marker.acknowledge(location, userId, token),
    }
  }

  // A null location is a fresh runtime. It cannot reuse another instance's progress.
  async inspect(scope: ChatScope, location: SkillInstallLocation | null,
    claimedToken: string | null): Promise<SkillChangePlan | undefined> {
    const { userId } = scope
    const projectId = scope.projectKind === 'project' ? scope.projectId : undefined
    let token = claimedToken
    for (let attempt = 0; attempt < 2; attempt++) {
      const changed = location ? await this.marker.check(location, token) : token !== null
      if (!changed) return
      const expected = await this.repository.effectiveChatSkills({ userId }, projectId)
      const installed = location ? await location.listInstalledSkills(expected) : []
      const plan = compareSkills(token, expected, installed)
      if (location && !hasChanges(plan)) {
        if (await this.marker.acknowledge(location, userId, token)) return
      }
      const latest = await this.current(userId)
      if (latest === token) {
        if (hasChanges(plan)) return plan
        if (location) throw new Error('Skill marker confirmation failed')
        return
      }
      token = latest
    }
    throw new Error('Skill changes are still in progress')
  }
}
