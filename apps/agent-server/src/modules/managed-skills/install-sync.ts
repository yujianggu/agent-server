import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { checkAccess } from '../../adapters/persistence/model.js'
import { projectSkillStorageOwner } from '../../adapters/persistence/project-skill-owner.js'
import { cancelGitOperation, failGitOperation, finishGitOperation, getGitOperation, insertGitOperation, latestGitOperationId,
  lockInstallWorkspace, pendingGitOperations, type GitOperation } from '../../adapters/persistence/skill-install-git-operations.js'
import { withAuditUser } from '../../audit-actor.js'
import { ServiceError } from '../../service-error.js'
import { GitSkillConflict, GitSkillInvalid } from './git-repository.js'
import { activate, effective, effectiveKey, pathReference, pinPath, samePin, scopeFields, storedPath,
  type EffectiveRow, type InstallLocation, type InstallPin } from './install-state.js'
import { readInstallFiles, sourceStillPublished, type InstalledProjectionGit } from './install-source.js'

export type { InstallLocation, InstallPin, InstalledProjectionGit }
const superseded = () => new ServiceError('MARKET_INSTALLATION_CHANGED', 409)

function effectiveLocation(op: GitOperation): InstallLocation {
  return { workspaceId: op.workspaceId, ownerUserId: op.ownerUserId, skillKey: op.skillKey,
    ...(op.scopeType === 'project' ? { projectId: op.scopeId } : {}) }
}

function publicFailure(error: unknown) {
  if (error instanceof ServiceError) return error
  if (error instanceof GitSkillConflict) return new ServiceError('SKILL_SOURCE_CONFLICT', 409)
  if (error instanceof GitSkillInvalid) return new ServiceError('SKILL_SOURCE_INVALID', 422)
  return new ServiceError('SKILL_GIT_UNAVAILABLE', 503)
}

/** Persist a tombstone even when the only earlier install is still fetching or awaiting Git. */
async function planSkillRemoval(tx: Transaction, location: InstallLocation): Promise<string> {
  const current = await effective(tx, location)
  if (current) await tx.run('DELETE FROM managed_skill_installations WHERE id=CAST($1 AS BIGINT)', [String(current.id)])
  return insertGitOperation(tx, { ...scopeFields(location), kind: 'remove',
    source: current?.source ?? (location.skillKey.startsWith('repo_') ? 'repository' : 'mine'),
    versionNumber: null, sourceCommit: null, releaseRequestId: null, oldPath: current ? storedPath(location, current) : null,
    targetPath: null, payload: {} })
}

export async function planProjectSkillRemoval(tx: Transaction, workspaceId: string, projectId: string): Promise<string[]> {
  const owner = await projectSkillStorageOwner(tx, workspaceId, projectId)
  const pending = await tx.rows<{ skill_key: string; owner_user_id: string }>(`SELECT skill_key, owner_user_id
    FROM skill_install_git_operations WHERE workspace_id=$1 AND scope_type='project' AND scope_id=$2
    AND status='pending' AND kind='install'`, [workspaceId, projectId])
  const targets = new Map(pending.map(row => [row.skill_key, row.owner_user_id]))
  if (owner) {
    const current = await tx.rows<EffectiveRow>('SELECT * FROM managed_skill_installations WHERE workspace_id=$1 AND project_id=CAST($2 AS BIGINT)',
      [workspaceId, projectId])
    for (const row of current) targets.set(await effectiveKey(tx, row), owner)
  }
  const operations = []
  for (const [skillKey, ownerUserId] of targets) operations.push(await planSkillRemoval(tx, { workspaceId, projectId, skillKey, ownerUserId }))
  return operations
}

export class SkillInstallSync {
  constructor(private readonly database: Database, private readonly git: InstalledProjectionGit) {}

  /** The caller has locked this workspace before validating the action and resolving its source. */
  async planInstall(tx: Transaction, location: InstallLocation, pin: InstallPin): Promise<string> {
    const current = await effective(tx, location)
    const oldPath = current ? storedPath(location, current) : null
    // Reinstalling the same managed version through the other entry point retains its original
    // draft/release pin and installed_at while still repairing a missing installed Git directory.
    if (current && pin.source !== 'repository' && current.version_number === pin.version) {
      return insertGitOperation(tx, { ...scopeFields(location), kind: 'install', source: current.source,
        versionNumber: current.version_number, sourceCommit: current.source_commit, releaseRequestId: current.release_request_id,
        oldPath, targetPath: oldPath, payload: {} })
    }
    return insertGitOperation(tx, { ...scopeFields(location), kind: 'install', source: pin.source, versionNumber: pin.version,
      sourceCommit: pin.commit, releaseRequestId: pin.requestId ?? null, oldPath, targetPath: pinPath(location, pin),
      payload: { ...(pin.draftPath ? { draftPath: pin.draftPath } : {}), ...(pin.legacyDraftPath ? { legacyDraftPath: pin.legacyDraftPath } : {}) } })
  }

  readonly planRemove = planSkillRemoval
  readonly removeProject = planProjectSkillRemoval

  private async install(tx: Transaction, op: GitOperation, writing: (path: string) => void): Promise<ServiceError | string | undefined> {
    const location = effectiveLocation(op)
    const current = await effective(tx, location)
    try {
      await checkAccess(tx, { workspaceId: op.workspaceId, userId: op.ownerUserId }, location.projectId ?? null)
      if (location.projectId && await projectSkillStorageOwner(tx, op.workspaceId, location.projectId) !== op.ownerUserId) {
        throw new ServiceError('FORBIDDEN', 403)
      }
      if (!samePin(current, op) && !await sourceStillPublished(tx, op)) throw superseded()
      if (!op.targetPath) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
      const files = await readInstallFiles(tx, op, this.git)
      writing(op.targetPath)
      await this.git.ensureInstalled(op.targetPath, files)
    } catch (error) {
      // Authorization or source changes invalidate a queued install permanently. Transient Git
      // failures leave its immutable source pin and the previous effective installation intact.
      if (error instanceof ServiceError && [403, 409].includes(error.status)) {
        await cancelGitOperation(tx, op.id)
        return error
      }
      throw error
    }
    await activate(tx, op, current)
    await finishGitOperation(tx, op.id)
    if (op.oldPath && op.oldPath !== op.targetPath) {
      return insertGitOperation(tx, { ...op, kind: 'cleanup', oldPath: op.oldPath, targetPath: null, payload: {} })
    }
  }

  private async clean(tx: Transaction, op: GitOperation, writing: (path: string) => void) {
    if (!op.oldPath) return
    const reference = await pathReference(tx, op, op.oldPath)
    if (!reference) {
      writing(op.oldPath)
      await this.git.removeInstalled(op.oldPath)
    } else if (reference !== 'pending' && op.payload.verify === true) {
      // A previously disconnected writer may have deleted a now-active path after losing its
      // database lock. Recreate it from the current installation, not the stale cleanup request.
      const files = await readInstallFiles(tx, { ...op, payload: {}, source: reference.source,
        sourceCommit: reference.source_commit }, this.git)
      writing(op.oldPath)
      await this.git.ensureInstalled(op.oldPath, files)
    }
  }

  private async recordFailure(op: GitOperation, error: ServiceError, touched: string | undefined) {
    await this.database.transaction(async tx => {
      await lockInstallWorkspace(tx, op.workspaceId)
      await failGitOperation(tx, op.id, error.code)
      if (!touched) return
      const latest = await getGitOperation(tx, op.id)
      // An ordinary pending install will retry its ensure, or enqueue cleanup if superseded.
      // A verification request is never superseded and will itself retry.
      if (latest?.status === 'pending' && (op.kind === 'install' || op.payload.verify === true)) return
      const candidates = await tx.rows<{ payload: Record<string, unknown> }>(`SELECT payload FROM skill_install_git_operations
        WHERE workspace_id=$1 AND old_path=$2 AND kind='cleanup' AND status='pending'`, [op.workspaceId, touched])
      if (!candidates.some(row => row.payload.verify === true)) {
        await insertGitOperation(tx, { ...op, kind: 'cleanup', oldPath: touched, targetPath: null, payload: { verify: true } })
      }
    })
  }

  async run(operationId: string): Promise<void> {
    const first = await this.database.transaction(tx => getGitOperation(tx, operationId))
    if (!first || first.status === 'superseded') throw superseded()
    if (first.status === 'complete') return
    let result: ServiceError | string | undefined
    let touched: string | undefined
    const writing = (path: string) => { touched = path }
    try {
      // Hold the same cross-instance workspace lock across the Git operation and the effective
      // state write. A crash after Git leaves a pending, idempotent intent for another worker.
      result = await withAuditUser(first.ownerUserId, () => this.database.transaction(async tx => {
        await lockInstallWorkspace(tx, first.workspaceId)
        const op = await getGitOperation(tx, operationId)
        if (!op || op.status === 'superseded') return superseded()
        if (op.status === 'complete') return
        if (op.kind === 'install') return this.install(tx, op, writing)
        await this.clean(tx, op, writing)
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
    const operations = await this.database.transaction(tx => pendingGitOperations(tx, limit))
    let failed = 0
    for (const operationId of operations) {
      try { await this.run(operationId) } catch { failed++ }
    }
    return { processed: operations.length, failed }
  }

  async backfill(options: { repair?: boolean } = {}) {
    const counts = { enqueued: 0, skipped: 0, unresolved: 0 }
    let cursor: string | number = 0
    for (;;) {
      const rows = await this.database.transaction(tx => tx.rows<EffectiveRow>(`SELECT * FROM managed_skill_installations
        WHERE scope_type <> 'system' AND id > CAST($1 AS BIGINT) ORDER BY id LIMIT 128`, [cursor]))
      if (!rows.length) return counts
      for (const row of rows) {
        const result = await this.database.transaction(async tx => {
          await lockInstallWorkspace(tx, row.workspace_id)
          const projectId = row.project_id === null ? undefined : String(row.project_id)
          const ownerUserId = projectId ? await projectSkillStorageOwner(tx, row.workspace_id, projectId) : row.user_id
          if (!ownerUserId) return 'unresolved'
          const location = { workspaceId: row.workspace_id, ownerUserId, skillKey: await effectiveKey(tx, row), projectId }
          const current = await effective(tx, location)
          if (!current || current.id !== row.id) return 'skipped'
          const latest = await latestGitOperationId(tx, scopeFields(location))
          if (latest) {
            const journaled = await getGitOperation(tx, latest)
            if (journaled?.status === 'pending' || (!options.repair && journaled?.status === 'complete' && samePin(current, journaled))) return 'skipped'
          }
          await this.planInstall(tx, location, { source: current.source, version: current.version_number,
            commit: current.source_commit, requestId: current.release_request_id })
          return 'enqueued'
        })
        counts[result]++
      }
      cursor = rows[rows.length - 1]!.id
    }
  }
}
