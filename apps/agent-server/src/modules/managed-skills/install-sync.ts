import { randomUUID } from 'node:crypto'
import { storage, packageTransaction, type PackageKind } from './records.js'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { checkAccess } from '../../adapters/persistence/model.js'
import { projectSkillStorageOwner } from '../../adapters/persistence/project-skill-owner.js'
import { cancelGitOperation, failGitOperation, finishGitOperation, getGitOperation, insertGitOperation, latestIntent,
  isExternalProjection, lockInstallCatalog, pendingGitOperations, ownsPathLease, validPathLease, releasePath, renewPath,
  reservePath, type GitOperation } from '../../adapters/persistence/skill-install-git-operations.js'
import { withAuditUser } from '../../audit-actor.js'
import { ServiceError } from '../../service-error.js'
import { GitSkillConflict, GitSkillInvalid, installedSkillKey, ManagedSkillGit, type GitSkillFiles } from './git-repository.js'
import { ownsCleanupPath, pinPath, resumeInstallPath, storedPath } from './install-paths.js'
import { activate, effective, effectiveKey, pathReference, samePin, scopeFields,
  type EffectiveRow, type InstallLocation, type InstallPin } from './install-state.js'
import { installedByCode, installTarget, type InstallOptions } from './install-target.js'
import { projectedSkillHash } from './skill-source-digest.js'
import { markSkillChange } from './resource-changes.js'
import { operationMetadata, readExternalFiles, planInstallRead, sourceStillPublished, type InstallationMetadata, type InstalledProjectionGit } from './install-source.js'

export type { InstallLocation, InstallPin, InstalledProjectionGit }
type WriteResult = { managedHash?: string; pluginSkills?: InstallationMetadata['pluginSkills'] }
type GitWrite = {
  action: 'ensure' | 'remove'
  git: InstalledProjectionGit
  path: string
  read?: () => Promise<GitSkillFiles>
  repairCommit?: string
}
type ProjectionProvider = InstalledProjectionGit | ((tx: Transaction) => Promise<InstalledProjectionGit>)
const superseded = () => new ServiceError('MARKET_INSTALLATION_CHANGED', 409)

function effectiveLocation(op: GitOperation): InstallLocation {
  return { ownerUserId: op.ownerUserId, skillKey: op.skillKey,
    ...(op.scopeType === 'project' ? { projectId: op.scopeId } : {}) }
}

export function publicFailure(error: unknown) {
  if (error instanceof ServiceError) return error
  if (error instanceof GitSkillConflict) return new ServiceError('SKILL_SOURCE_CONFLICT', 409)
  if (error instanceof GitSkillInvalid) return new ServiceError('SKILL_SOURCE_INVALID', 422)
  return new ServiceError('SKILL_GIT_UNAVAILABLE', 503)
}

/** Persist a tombstone even when the only earlier install is still awaiting Git. */
async function queueRemoval(tx: Transaction, location: InstallLocation, current: EffectiveRow | undefined): Promise<string> {
  return insertGitOperation(tx, { ...scopeFields(location), kind: 'remove', skillCode: current?.skill_code,
    source: current?.source ?? (location.skillKey.startsWith('repo_') ? 'repository' : 'mine'),
    versionNumber: null, sourceCommit: null, releaseRequestId: null, oldPath: current ? await storedPath(tx, location, current) : null,
    targetPath: null, payload: {} })
}

export async function planProjectSkillRemoval(tx: Transaction, projectId: string): Promise<string[]> {
  const owner = await projectSkillStorageOwner(tx, projectId)
  const pending = await tx.rows<{ skill_key: string; owner_user_id: string }>(`SELECT skill_key, owner_user_id
    FROM ${storage(tx).operations} WHERE scope_type='project' AND scope_id=$1
    AND status='pending' AND kind='install'`, [projectId])
  const targets = new Map(pending.map(row => [row.skill_key, row.owner_user_id]))
  if (owner) {
    const current = await tx.rows<EffectiveRow>(`SELECT *, ${storage(tx).id} AS skill_id, ${storage(tx).code} AS skill_code FROM ${storage(tx).installations} WHERE project_id=CAST($1 AS BIGINT)`,
      [projectId])
    for (const row of current) targets.set(await effectiveKey(tx, row), owner)
  }
  const operations = []
  // Project removal deletes the complete scope and marks the owner once after both queues are ready.
  for (const [skillKey, ownerUserId] of targets) {
    const location = { projectId, skillKey, ownerUserId }
    operations.push(await queueRemoval(tx, location, await effective(tx, location)))
  }
  return operations
}

export class SkillInstallSync {
  constructor(private readonly database: Database, private readonly git: ProjectionProvider,
    private readonly kind: PackageKind = 'skill', private readonly externalGit: ProjectionProvider = git,
    private readonly refreshCheckout?: () => Promise<void>) {}

  async systemRepository(tx: Transaction, external = false) {
    if (this.kind !== 'skill') throw new ServiceError('CAPABILITY_UNAVAILABLE', 503)
    return this.projection(tx, external)
  }

  refreshSystemCheckout() {
    void this.refreshCheckout?.()
  }

  private projection(tx: Transaction, external: boolean) {
    const provider = external ? this.externalGit : this.git
    return typeof provider === 'function' ? provider(tx) : provider
  }

  // The external snapshot is pinned in the local market repository. Only plugin
  // installations also live there; every skill is published to installed/shared.
  private async installFiles(tx: Transaction, op: GitOperation, destination: InstalledProjectionGit) {
    const source = this.kind === 'skill' && op.source === 'repository'
      ? await this.projection(tx, true) : destination
    return planInstallRead(tx, op, source)
  }

  private transaction<T>(fn: (tx: Transaction) => Promise<T>) {
    return this.database.transaction(tx => fn(packageTransaction(tx, this.kind)))
  }

  async readExternal(tx: Transaction, sourceCode: string, code: string, commit: string, ready = false) {
    try {
      const git = await this.projection(tx, true)
      return await readExternalFiles(git, sourceCode, code, commit, this.kind, ready)
    } catch (error) {
      throw publicFailure(error)
    }
  }

  /** The caller has locked the installation catalog before validating the action and resolving its source. */
  async planInstall(tx: Transaction, location: InstallLocation, pin: InstallPin, options: InstallOptions = {}): Promise<string> {
    await this.projection(tx, this.kind === 'plugin' && pin.source === 'repository')
    return this.enqueueInstall(tx, location, pin, options)
  }

  private async enqueueInstall(tx: Transaction, location: InstallLocation, pin: InstallPin, options: InstallOptions) {
    const original = pin.source === 'repository' ? await effective(tx, location) : undefined
    const skillCode = options.skillCode ?? original?.skill_code
    if (!skillCode) throw new ServiceError('SKILL_ENTRY_INVALID', 422)
    if (original && original.skill_code !== skillCode) throw new ServiceError('SKILL_INSTALL_CODE_CHANGED', 409)
    const metadata = options.metadata ?? original?.installation_metadata
    const { current, previousKey } = await installTarget(tx, location, pin, skillCode, options)
    const oldPath = current && previousKey ? await storedPath(tx, { ...location, skillKey: previousKey }, current) : null
    return insertGitOperation(tx, { ...scopeFields(location), skillCode, kind: 'install', source: pin.source,
      versionNumber: pin.version, sourceCommit: pin.commit, releaseRequestId: pin.requestId ?? null,
      oldPath, targetPath: await pinPath(tx, location, { ...pin, metadata }, skillCode),
      payload: { ...(metadata ? { metadata } : {}), ...(previousKey ? { oldSkillKey: previousKey, oldSource: current?.source } : {}) } })
  }

  async planRemove(tx: Transaction, location: InstallLocation) {
    const external = location.skillKey.startsWith('repo_')
    if (this.kind === 'plugin' || !external) await this.projection(tx, external)
    const current = await effective(tx, location)
    if (current) {
      const removed = await tx.run(`DELETE FROM ${storage(tx).installations} WHERE id=CAST($1 AS BIGINT)`, [String(current.id)])
      if (removed && this.kind === 'skill') await markSkillChange(tx, location.ownerUserId)
    }
    return queueRemoval(tx, location, current)
  }

  readonly removeProject = planProjectSkillRemoval

  private async validateInstall(tx: Transaction, op: GitOperation) {
    const location = effectiveLocation(op)
    if (!op.skillCode || !op.targetPath || !op.sourceCommit) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
    const current = await installedByCode(tx, location, op.skillCode)
    await checkAccess(tx, { userId: op.ownerUserId }, location.projectId ?? null)
    if (location.projectId && await projectSkillStorageOwner(tx, location.projectId) !== op.ownerUserId) {
      throw new ServiceError('FORBIDDEN', 403)
    }
    if (!await samePin(tx, current, op) && !await sourceStillPublished(tx, op)) throw superseded()
    const pin = { source: op.source, version: op.versionNumber, commit: op.sourceCommit,
      metadata: op.source === 'repository' ? operationMetadata(op) : null }
    if (op.targetPath !== await pinPath(tx, location, pin, op.skillCode)) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
    return current
  }

  private async planWrite(tx: Transaction, op: GitOperation): Promise<GitWrite | undefined> {
    if (op.kind === 'install') {
      const git = await this.projection(tx, this.kind === 'plugin' && op.source === 'repository')
      await this.validateInstall(tx, op)
      return { action: 'ensure', path: op.targetPath!, git, read: await this.installFiles(tx, op, git) }
    }
    if (!op.oldPath || !await ownsCleanupPath(tx, op.ownerUserId, op.oldPath)) return
    const reference = await pathReference(tx, op, op.oldPath)
    if (!reference) {
      if (op.payload.verifyTarget !== true && this.kind === 'skill' && isExternalProjection(op)) {
        // A local-only legacy projection is not authority to delete an official tree.
        const [last] = await tx.rows<{ payload: GitOperation['payload'] }>(
          `SELECT payload FROM skill_install_git_operations WHERE owner_user_id=$1 AND target_path=$2
            AND kind='install' AND status='complete' ORDER BY id DESC LIMIT 1`, [op.ownerUserId, op.oldPath])
        if (last?.payload.installedRepository !== 'official') return
      }
      const git = await this.projection(tx, this.kind === 'plugin' && isExternalProjection(op))
      const read = op.payload.verifyTarget === true ? await this.installFiles(tx, op, git) : undefined
      return { action: 'remove', path: op.oldPath, git, read }
    }
    if (reference === 'pending' || op.payload.verify !== true) return
    // A disconnected writer may have removed a tree after its intended removal was cancelled.
    const git = await this.projection(tx, this.kind === 'plugin' && reference.source === 'repository')
    const read = await this.installFiles(tx, { ...op, skillKey: await effectiveKey(tx, reference),
      payload: reference.source === 'repository' ? { metadata: reference.installation_metadata } : {}, versionNumber: reference.version_number,
      skillCode: reference.skill_code, source: reference.source, sourceCommit: reference.source_commit }, git)
    return { action: 'ensure', path: op.oldPath, git, read, repairCommit: reference.source_commit }
  }

  private async failIntent(tx: Transaction, op: GitOperation, error: ServiceError) {
    if (op.kind === 'install' && ['FORBIDDEN', 'MARKET_INSTALLATION_CHANGED', 'SKILL_INSTALL_CODE_CHANGED'].includes(error.code)) {
      await cancelGitOperation(tx, op.id, { invalidEntry: error.code === 'SKILL_INSTALL_CODE_CHANGED' })
      return
    }
    await failGitOperation(tx, op.id, error.code)
  }

  private async claim(id: string, token: string) {
    return this.transaction(async tx => {
      await lockInstallCatalog(tx)
      let op = await getGitOperation(tx, id)
      if (!op || op.status === 'superseded') throw superseded()
      if (op.status === 'complete') return
      if (validPathLease(op)) throw new ServiceError('SKILL_GIT_UNAVAILABLE', 503)
      if (op.payload.pathLease) op = await releasePath(tx, op)
      let work: GitWrite | undefined
      try {
        if (op.kind === 'install' && op.targetPath && installedSkillKey(op.targetPath) !== null) {
          await resumeInstallPath(tx, op)
          op = (await getGitOperation(tx, id))!
        }
        work = await this.planWrite(tx, op)
      } catch (error) {
        // Before a token exists only this locked transaction can own the failure.
        // Commit cancellation or backoff together with clearing an expired lease.
        const failure = publicFailure(error)
        await this.failIntent(tx, op, failure)
        return failure
      }
      if (!work) return finishGitOperation(tx, id)
      if (!await reservePath(tx, op, work.path, token)) throw new ServiceError('SKILL_GIT_UNAVAILABLE', 503)
      return { op, work }
    })
  }

  private async checkWriter(id: string, token: string, work: GitWrite) {
    await this.transaction(async tx => {
      await lockInstallCatalog(tx)
      const op = await getGitOperation(tx, id)
      if (!op || op.status !== 'pending') throw superseded()
      if (!validPathLease(op, token)) throw new ServiceError('SKILL_GIT_UNAVAILABLE', 503)
      const planned = await this.planWrite(tx, op)
      if (!planned || planned.action !== work.action || planned.path !== work.path
        || planned.repairCommit !== work.repairCommit) throw superseded()
      await renewPath(tx, op, token)
    })
  }

  private async performWrite(op: GitOperation, token: string, work: GitWrite, writing: () => void): Promise<WriteResult> {
    const { git, path } = work
    const files = await work.read?.()
    // A slow read may have outlived the worker's claim. Native Git also checks
    // immediately before each conditional push, including retries on branch races.
    const check = () => this.checkWriter(op.id, token, work)
    await check()
    writing()
    if (work.action === 'ensure') {
      if (git instanceof ManagedSkillGit) await git.ensureInstalled(path, files!, this.kind, check)
      else if (this.kind === 'plugin') await git.ensureInstalled(path, files!, this.kind)
      else await git.ensureInstalled(path, files!)
      if (op.kind === 'install' && this.kind === 'skill' && op.source !== 'repository') {
        return { managedHash: projectedSkillHash(files!) }
      }
      if (op.kind === 'install' && this.kind === 'plugin' && op.source === 'repository') {
        // Derive the inventory from the same validated snapshot that reached Git.
        const pluginSkills = files!.files.flatMap(({ path }) => {
          const match = /^skills\/([^/]+)\/SKILL\.md$/.exec(path)
          return match ? [{ id: match[1]!, path }] : []
        })
        return { pluginSkills }
      }
    } else if (git instanceof ManagedSkillGit) await git.removeInstalled(path, files, this.kind, check)
    else if (this.kind === 'plugin') await git.removeInstalled(path, files, this.kind)
    else if (files) await git.removeInstalled(path, files)
    else await git.removeInstalled(path)
    return {}
  }

  private async complete(id: string, token: string, result: WriteResult) {
    return this.transaction(async tx => {
      await lockInstallCatalog(tx)
      const current = await getGitOperation(tx, id)
      if (!current || current.status !== 'pending') throw superseded()
      if (!validPathLease(current, token)) throw new ServiceError('SKILL_GIT_UNAVAILABLE', 503)
      const op = await releasePath(tx, current)
      if (op.kind === 'install') {
        // The write has already succeeded. Credential rotation must not discard
        // that success, but a disabled destination must still block activation.
        if (this.kind === 'skill' || op.source !== 'repository') {
          const [source] = await tx.rows<{ enabled: boolean }>(`SELECT enabled FROM market_sources
            WHERE kind=$1 AND source_type='official' FOR SHARE`, [this.kind])
          if (source && !source.enabled) throw new ServiceError('MARKET_OFFICIAL_SOURCE_DISABLED', 409)
        }
        const effectiveOp = result.pluginSkills ? { ...op, payload: {
          ...op.payload, metadata: { ...operationMetadata(op), pluginSkills: result.pluginSkills },
        } } : op
        await activate(tx, effectiveOp, await this.validateInstall(tx, op), result.managedHash)
      }
      await finishGitOperation(tx, op)
      if (op.kind === 'install' && op.oldPath && op.oldPath !== op.targetPath) {
        return insertGitOperation(tx, { ...op, kind: 'cleanup', oldPath: op.oldPath, targetPath: null })
      }
    })
  }

  private async recordFailure(op: GitOperation, token: string, error: ServiceError, touched: string | undefined) {
    await this.transaction(async tx => {
      await lockInstallCatalog(tx)
      const latest = await getGitOperation(tx, op.id)
      if (!latest) return
      const owned = ownsPathLease(latest, token)
      if (owned) await releasePath(tx, latest)
      if (latest.status === 'pending' && owned) await this.failIntent(tx, latest, error)
      if (!touched) return
      // A pending install will retry its ensure. A completed or superseded intent
      // may have been overtaken and needs a verification against today's references.
      if (latest.status === 'pending' && (op.kind === 'install' || op.payload.verify === true)) return
      const candidates = await tx.rows<{ payload: Record<string, unknown> }>(`SELECT payload FROM ${storage(tx).operations}
        WHERE old_path=$1 AND kind='cleanup' AND status='pending'`, [touched])
      if (!candidates.some(row => row.payload.verify === true)) {
        await insertGitOperation(tx, { ...op, kind: 'cleanup', oldPath: touched, targetPath: null,
          payload: { ...op.payload, verify: true, verifyTarget: op.kind === 'install' || op.payload.verifyTarget === true } })
      }
    })
  }

  async run(operationId: string): Promise<void> {
    const first = await this.transaction(tx => getGitOperation(tx, operationId))
    if (!first || first.status === 'superseded') throw superseded()
    if (first.status === 'complete') return
    const token = randomUUID()
    let touched: string | undefined
    let op = first
    const cleanup = await withAuditUser(first.ownerUserId, async () => {
      const job = await this.claim(operationId, token).catch(error => { throw publicFailure(error) })
      if (!job) return
      if (job instanceof ServiceError) throw job
      op = job.op
      try {
        const result = await this.performWrite(op, token, job.work, () => { touched = job.work.path })
        return await this.complete(operationId, token, result)
      } catch (error) {
        const failure = publicFailure(error)
        await this.recordFailure(op, token, failure, touched)
        throw failure
      }
    })
    if (touched && (this.kind === 'skill' || !isExternalProjection(op))) void this.refreshCheckout?.()
    // Cleanup has its own durable retry and cannot revoke a completed activation.
    if (cleanup) await this.run(cleanup).catch(() => undefined)
  }

  async recover(limit = 32) {
    const operations = await this.transaction(tx => pendingGitOperations(tx, limit))
    let failed = 0
    for (const operationId of operations) {
      try { await this.run(operationId) } catch { failed++ }
    }
    return { processed: operations.length, failed }
  }

  async backfill(options: { repair?: boolean } = {}) {
    const counts = { enqueued: 0, skipped: 0, unresolved: 0 }
    let cursor = '0'
    for (;;) {
      const rows = await this.transaction(tx => tx.rows<EffectiveRow>(`SELECT *, ${storage(tx).id} AS skill_id, ${storage(tx).code} AS skill_code FROM ${storage(tx).installations}
        WHERE scope_type <> 'system' AND id > CAST($1 AS BIGINT) ORDER BY id LIMIT 128`, [cursor]))
      if (!rows.length) return counts
      for (const row of rows) {
        const result = await this.transaction(async tx => {
          await lockInstallCatalog(tx)
          const projectId = row.project_id === null ? undefined : String(row.project_id)
          const ownerUserId = projectId ? await projectSkillStorageOwner(tx, projectId) : row.user_id
          if (!ownerUserId) return 'unresolved'
          const location = { ownerUserId, skillKey: await effectiveKey(tx, row), projectId }
          const current = await effective(tx, location)
          if (!current || current.id !== row.id || current.source_commit !== row.source_commit || current.source !== row.source) return 'skipped'
          const pin = { source: current.source, version: current.version_number,
            commit: current.source_commit, requestId: current.release_request_id,
            metadata: current.source === 'repository' ? current.installation_metadata : null }
          const latest = await latestIntent(tx, scopeFields(location), row.skill_code)
          if (latest) {
            const journaled = await getGitOperation(tx, latest)
            if (journaled?.status === 'pending') return 'skipped'
            if (!options.repair && journaled?.status === 'complete' && await samePin(tx, current, journaled)
              && (this.kind !== 'skill' || current.source !== 'repository' || journaled.payload.installedRepository === 'official')
              && journaled.targetPath === await pinPath(tx, location, pin, current.skill_code)) {
              return 'skipped'
            }
          }
          // Resolve Git per operation in recover(). One unavailable provider must not stop the scan.
          await this.enqueueInstall(tx, location, pin, { skillCode: current.skill_code })
          return 'enqueued'
        })
        counts[result]++
      }
      cursor = String(rows[rows.length - 1]!.id)
    }
  }
}
