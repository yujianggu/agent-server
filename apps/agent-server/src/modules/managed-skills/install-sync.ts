import { storage, packageTransaction, type PackageKind } from './records.js'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { checkAccess } from '../../adapters/persistence/model.js'
import { projectSkillStorageOwner } from '../../adapters/persistence/project-skill-owner.js'
import { cancelGitOperation, failGitOperation, finishGitOperation, getGitOperation, insertGitOperation, latestIntent,
  isExternalProjection, lockInstallCatalog, pendingGitOperations, type GitOperation } from '../../adapters/persistence/skill-install-git-operations.js'
import { withAuditUser } from '../../audit-actor.js'
import { ServiceError } from '../../service-error.js'
import { GitSkillConflict, GitSkillInvalid, installedSkillKey } from './git-repository.js'
import { ownsCleanupPath, pinPath, resumeInstallPath, storedPath } from './install-paths.js'
import { activate, effective, effectiveKey, pathReference, samePin, scopeFields,
  type EffectiveRow, type InstallLocation, type InstallPin } from './install-state.js'
import { installedByCode, installTarget, type InstallOptions } from './install-target.js'
import { operationMetadata, readExternalFiles, readInstallFiles, sourceStillPublished, type InstalledProjectionGit } from './install-source.js'

export type { InstallLocation, InstallPin, InstalledProjectionGit }
type ProjectionProvider = InstalledProjectionGit | ((tx: Transaction) => Promise<InstalledProjectionGit>)
const superseded = () => new ServiceError('MARKET_INSTALLATION_CHANGED', 409)

function effectiveLocation(op: GitOperation): InstallLocation {
  return { ownerUserId: op.ownerUserId, skillKey: op.skillKey,
    ...(op.scopeType === 'project' ? { projectId: op.scopeId } : {}) }
}

function publicFailure(error: unknown) {
  if (error instanceof ServiceError) return error
  if (error instanceof GitSkillConflict) return new ServiceError('SKILL_SOURCE_CONFLICT', 409)
  if (error instanceof GitSkillInvalid) return new ServiceError('SKILL_SOURCE_INVALID', 422)
  return new ServiceError('SKILL_GIT_UNAVAILABLE', 503)
}

/** Persist a tombstone even when the only earlier install is still awaiting Git. */
async function planSkillRemoval(tx: Transaction, location: InstallLocation): Promise<string> {
  const current = await effective(tx, location)
  if (current) await tx.run(`DELETE FROM ${storage(tx).installations} WHERE id=CAST($1 AS BIGINT)`, [String(current.id)])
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
  for (const [skillKey, ownerUserId] of targets) operations.push(await planSkillRemoval(tx, { projectId, skillKey, ownerUserId }))
  return operations
}

export class SkillInstallSync {
  constructor(private readonly database: Database, private readonly git: ProjectionProvider,
    private readonly kind: PackageKind = 'skill', private readonly externalGit: ProjectionProvider = git) {}

  private projection(tx: Transaction, external: boolean) {
    const provider = external ? this.externalGit : this.git
    return typeof provider === 'function' ? provider(tx) : provider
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
    await this.projection(tx, pin.source === 'repository')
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
    await this.projection(tx, location.skillKey.startsWith('repo_'))
    return planSkillRemoval(tx, location)
  }

  readonly removeProject = planProjectSkillRemoval

  private async install(tx: Transaction, op: GitOperation, git: InstalledProjectionGit, writing: (path: string) => void): Promise<ServiceError | string | undefined> {
    const location = effectiveLocation(op)
    if (!op.skillCode) throw new ServiceError('SKILL_ENTRY_INVALID', 422)
    const current = await installedByCode(tx, location, op.skillCode)
    try {
      await checkAccess(tx, { userId: op.ownerUserId }, location.projectId ?? null)
      if (location.projectId && await projectSkillStorageOwner(tx, location.projectId) !== op.ownerUserId) {
        throw new ServiceError('FORBIDDEN', 403)
      }
      if (!await samePin(tx, current, op) && !await sourceStillPublished(tx, op)) throw superseded()
      if (!op.targetPath || !op.sourceCommit) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
      const pin = { source: op.source, version: op.versionNumber, commit: op.sourceCommit,
        metadata: op.source === 'repository' ? operationMetadata(op) : null }
      if (op.targetPath !== await pinPath(tx, location, pin, op.skillCode)) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
      const files = await readInstallFiles(tx, op, git)
      writing(op.targetPath)
      if (this.kind === 'plugin') await git.ensureInstalled(op.targetPath, files, this.kind)
      else await git.ensureInstalled(op.targetPath, files)
    } catch (error) {
      // Authorization or source changes invalidate a queued install permanently. Transient Git
      // failures leave its immutable source pin and the previous effective installation intact.
      if (error instanceof ServiceError && [403, 409].includes(error.status)) {
        await cancelGitOperation(tx, op.id, { invalidEntry: error.code === 'SKILL_INSTALL_CODE_CHANGED' })
        return error
      }
      throw error
    }
    await activate(tx, op, current)
    await finishGitOperation(tx, op.id)
    if (op.oldPath && op.oldPath !== op.targetPath) {
      return insertGitOperation(tx, { ...op, kind: 'cleanup', oldPath: op.oldPath, targetPath: null })
    }
  }

  private async clean(tx: Transaction, op: GitOperation, git: InstalledProjectionGit, writing: (path: string) => void) {
    if (!op.oldPath || !await ownsCleanupPath(tx, op.ownerUserId, op.oldPath)) return
    const reference = await pathReference(tx, op, op.oldPath)
    if (!reference) {
      // A cancelled install may have encountered a conflicting tree that was never ours.
      const expected = op.payload.verifyTarget === true ? await readInstallFiles(tx, op, git) : undefined
      writing(op.oldPath)
      if (this.kind === 'plugin') await git.removeInstalled(op.oldPath, expected, this.kind)
      else if (expected) await git.removeInstalled(op.oldPath, expected)
      else await git.removeInstalled(op.oldPath)
    } else if (reference !== 'pending' && op.payload.verify === true) {
      // A previously disconnected writer may have deleted a now-active path after losing its
      // database lock. Recreate it from the current installation, not the stale cleanup request.
      const files = await readInstallFiles(tx, { ...op, skillKey: await effectiveKey(tx, reference),
        payload: { metadata: reference.installation_metadata }, versionNumber: reference.version_number,
        skillCode: reference.skill_code, source: reference.source, sourceCommit: reference.source_commit }, git)
      writing(op.oldPath)
      if (this.kind === 'plugin') await git.ensureInstalled(op.oldPath, files, this.kind)
      else await git.ensureInstalled(op.oldPath, files)
    }
  }

  private async recordFailure(op: GitOperation, error: ServiceError, touched: string | undefined) {
    await this.transaction(async tx => {
      await lockInstallCatalog(tx)
      await failGitOperation(tx, op.id, error.code)
      if (!touched) return
      const latest = await getGitOperation(tx, op.id)
      // An ordinary pending install will retry its ensure, or enqueue cleanup if superseded.
      // A verification request is never superseded and will itself retry.
      if (latest?.status === 'pending' && (op.kind === 'install' || op.payload.verify === true)) return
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
    let result: ServiceError | string | undefined
    let touched: string | undefined
    const writing = (path: string) => { touched = path }
    try {
      if (first.kind === 'install' && first.targetPath && installedSkillKey(first.targetPath) !== null) {
        await withAuditUser(first.ownerUserId, () => this.transaction(async tx => {
          await lockInstallCatalog(tx)
          const op = await getGitOperation(tx, operationId)
          if (op?.status === 'pending') await resumeInstallPath(tx, op)
        }))
      }
      // Hold the same cross-instance catalog lock across the Git operation and the effective
      // state write. A crash after Git leaves a pending, idempotent intent for another worker.
      result = await withAuditUser(first.ownerUserId, () => this.transaction(async tx => {
        await lockInstallCatalog(tx)
        const op = await getGitOperation(tx, operationId)
        if (!op || op.status === 'superseded') return superseded()
        if (op.status === 'complete') return
        // Resolve once under the catalog lock. A disabled source leaves the operation pending.
        const git = await this.projection(tx, isExternalProjection(op))
        if (op.kind === 'install') return this.install(tx, op, git, writing)
        await this.clean(tx, op, git, writing)
        await finishGitOperation(tx, operationId)
      }))
    } catch (error) {
      const failure = publicFailure(error)
      await this.recordFailure(first, failure, touched)
      throw failure
    }
    if (result instanceof ServiceError) throw result
    if (result) {
      // The new version is already effective. Garbage collection has its own durable retry.
      await this.run(result).catch(() => undefined)
    }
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
            commit: current.source_commit, requestId: current.release_request_id, metadata: current.installation_metadata }
          const latest = await latestIntent(tx, scopeFields(location), row.skill_code)
          if (latest) {
            const journaled = await getGitOperation(tx, latest)
            if (journaled?.status === 'pending') return 'skipped'
            if (!options.repair && journaled?.status === 'complete' && await samePin(tx, current, journaled)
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
