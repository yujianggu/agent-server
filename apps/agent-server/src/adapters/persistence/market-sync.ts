import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { MarketSyncTask } from '@agent-server/protocol'
import { withAuditUser } from '../../audit-actor.js'
import { ServiceError } from '../../service-error.js'
import { validateManagedPlugin } from '../../modules/managed-plugins/validate-source.js'
import { GitSkillConflict, GitSkillUnavailable, safeSkillSegment, type ExternalSkillChange, type ManagedSkillGit } from '../../modules/managed-skills/git-repository.js'
import { discoverRepositorySkills } from '../../modules/marketplace/repository-skill-files.js'
import type { Database, Transaction } from './database.js'
import { checkAccess, StoreError, type Actor } from './model.js'
import { lockInstallCatalog } from './skill-install-git-operations.js'
import { MarketSyncRecords, requireSyncAdmin, syncSource, taskView, type Source } from './market-sync-records.js'
import { finishUnchanged, previousSync } from './market-sync-baseline.js'
import { planChanges, publishChanges, recordFailedChanges, type Plan } from './market-sync-publish.js'
import { requireMarketItemId } from './market-item-identity.js'

type ExternalGit = Pick<ManagedSkillGit, 'syncExternal' | 'read' | 'archive' | 'externalReceipt'>
  & Partial<Pick<ManagedSkillGit, 'verifyExternalBase'>>

export type MarketSyncOptions = {
  git: () => Promise<ExternalGit>
  pluginGit?: MarketSyncOptions['git']
  discover?: typeof discoverRepositorySkills
}
type Job = { task: MarketSyncTask; source: Source; owner: string; worker: string; plan: Plan | null }
type JobRow = { config_snapshot: Source; created_by_user_id: string; plan: Plan | null; worker_id: string | null }
class RejectedWrite extends Error {}
class AwaitingReceipt extends Error {}
const lease = () => new Date(Date.now() + 120000)
const stale = () => new StoreError('MARKET_ITEM_CHANGED', 409)
const unavailable = () => new StoreError('SKILL_GIT_UNAVAILABLE', 503)
function safeError(error: unknown) {
  if (error instanceof GitSkillConflict) return '本地来源分支发生冲突，请核对分支归属及最新提交。'
  if (error instanceof RejectedWrite || error instanceof GitSkillUnavailable) return '本地保存失败，请检查存储空间和目录权限后重试。'
  if (error instanceof ServiceError) {
    switch (error.code) {
      case 'MARKET_REPOSITORY_RATE_LIMITED': return '上游仓库已限流，请稍后重试。'
      case 'MARKET_REPOSITORY_UNAVAILABLE': return '无法匿名读取上游仓库，请检查公开访问权限、仓库地址、分支和网络。'
      case 'MARKET_REPOSITORY_HOST_UNTRUSTED': return '仓库主机不在允许访问的范围内，请核对仓库地址。'
      case 'SKILL_ENTRY_INVALID': return '未找到有效入口，请检查分支和扫描目录。'
      case 'SKILL_SOURCE_INVALID': return '来源文件校验失败，请检查文件路径、类型、数量和大小。'
      case 'PLUGIN_PACKAGE_INVALID': return '插件校验失败，请检查插件清单及其引用的文件。'
      case 'MARKET_HISTORY_UNAVAILABLE': return '本地历史版本不可用，请核对来源分支并恢复本地仓库后重试。'
      case 'MARKET_STORAGE_UNAVAILABLE':
      case 'SKILL_GIT_UNAVAILABLE': return '本地仓库不可用，请检查存储目录、访问权限及 Git 配置。'
      case 'MARKET_ITEM_CHANGED': return '来源配置或市场版本已变化，请刷新后重试。'
    }
  }
  return '同步未完成，请检查上游目录和本地存储后重试。'
}

export class MarketSourceSync extends MarketSyncRecords {
  constructor(
    db: Database,
    private readonly options?: MarketSyncOptions
  ) {
    super(db)
  }

  private git(kind: Source['kind']) {
    const load = kind === 'plugin' ? this.options?.pluginGit : this.options?.git
    if (!load) throw unavailable()
    return load()
  }

  private async revision(actor: Actor, reference: string, version?: number, previewSource?: string) {
    return this.db.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      if (previewSource !== undefined) await requireSyncAdmin(tx, actor)
      const id = await requireMarketItemId(tx, reference)
      const [card] = await tx.rows<{
        source_code: string
        kind: Source['kind']
        code: string
        market_commit: string
        version_number: number
      }>(
        `
        SELECT i.source_code,i.kind,COALESCE(i.skill_code,i.plugin_code) AS code,i.market_commit,i.version_number FROM market_items i
        JOIN market_sources s ON i.source_code=s.source_code WHERE i.id=CAST($1 AS BIGINT)
        AND i.source_type='repository' AND s.source_type='repository' AND i.kind=s.kind
        AND ${previewSource === undefined ? "s.enabled AND i.status='published'" : 'i.source_code=$2 AND i.sync_managed'}`,
        previewSource === undefined ? [id] : [id, previewSource]
      )
      if (!card) throw new StoreError('NOT_FOUND', 404)
      if (!card.market_commit || !card.version_number) throw new StoreError('MARKET_SKILL_NOT_SYNCED', 409)
      if (version !== undefined && version !== card.version_number) throw stale()
      const path = (card.kind === 'plugin' ? 'plugins/' : 'skills/') + safeSkillSegment(card.code)
      return { kind: card.kind, code: card.code, rev: ['external/' + card.source_code, path, card.market_commit] as const }
    })
  }

  files(actor: Actor, id: string, version?: number) {
    return this.readFiles(actor, id, version)
  }

  preview(actor: Actor, sourceCode: string, id: string, version: number) {
    return this.readFiles(actor, id, version, sourceCode)
  }

  private async readFiles(actor: Actor, id: string, version?: number, previewSource?: string) {
    const revision = await this.revision(actor, id, version, previewSource)
    const { kind, code, rev } = revision
    const files = await (await this.git(kind)).read(...rev)
    if (files.commit !== rev[2] || !isDeepStrictEqual(revision, await this.revision(actor, id, version, previewSource))) throw stale()
    if (kind !== 'plugin') return files
    try {
      validateManagedPlugin(code, files, true)
      return { ...files, executable: true }
    } catch (error) {
      if (!(error instanceof ServiceError) || error.status !== 422) throw error
      return { ...files, executable: false, compatibilityReason: error.code }
    }
  }

  async archive(actor: Actor, id: string, version?: number) {
    const revision = await this.revision(actor, id, version)
    const archive = await (await this.git(revision.kind)).archive(...revision.rev)
    if (!isDeepStrictEqual(revision, await this.revision(actor, id, version))) throw stale()
    return archive
  }

  private claim(id: string) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.rows<JobRow>(
        `SELECT * FROM market_source_sync_tasks WHERE id=CAST($1 AS BIGINT)
        AND (status='pending' OR (status='running' AND lease_until <= $2)) FOR UPDATE`,
        [id, new Date()]
      )
      if (!row) return
      const worker = randomUUID()
      await tx.run(
        `UPDATE market_source_sync_tasks SET worker_id=$2,lease_until=$3,status='running',
        started_at=COALESCE(started_at,$4) WHERE id=CAST($1 AS BIGINT)`,
        [id, worker, lease(), new Date()]
      )
      await tx.run("UPDATE market_sources SET sync_status='running' WHERE id=CAST($1 AS BIGINT)", [row.config_snapshot.id])
      return { task: taskView(row), source: row.config_snapshot, owner: row.created_by_user_id, worker, plan: row.plan }
    })
  }

  private async guarded<T>(job: Job, action: (tx: Transaction) => Promise<T>) {
    return this.db.transaction(async (tx) => {
      await lockInstallCatalog(tx)
      const [row] = await tx.rows(
        `SELECT 1 FROM market_source_sync_tasks
        WHERE id=CAST($1 AS BIGINT) AND status='running' AND worker_id=$2 FOR UPDATE`,
        [job.task.id, job.worker]
      )
      if (!row) throw stale()
      const s = await syncSource(tx, job.source.sourceCode)
      if (
        s.id !== job.source.id ||
        s.kind !== job.source.kind ||
        s.gitProvider !== job.source.gitProvider ||
        s.repoUrl !== job.source.repoUrl ||
        s.defaultBranch !== job.source.defaultBranch ||
        s.skillsRoot !== job.source.skillsRoot ||
        s.lastCommit !== job.source.lastCommit
      )
        throw stale()
      return action(tx)
    })
  }

  private async phase(job: Job, phase: MarketSyncTask['phase']) {
    await this.guarded(job, (tx) =>
      tx.run(
        `UPDATE market_source_sync_tasks SET phase=$2,lease_until=$3
      WHERE id=CAST($1 AS BIGINT)`,
        [job.task.id, phase, lease()]
      )
    )
  }

  private async prepare(job: Job, canSkip: boolean) {
    const discovery = this.options?.discover ?? discoverRepositorySkills
    if (!job.plan) await this.phase(job, 'scanning')
    const baseline = canSkip && !job.plan && !job.task.force && job.task.triggerType !== 'retry'
      ? await this.guarded(job, tx => previousSync(tx, job.source, job.task.id)) : undefined
    const scan = await discovery(job.source, job.source.skillsRoot, job.plan?.upstream, baseline?.upstream)
    if (scan.unchanged) {
      if (!baseline || scan.commit !== baseline.upstream) throw stale()
      // Source edits, card writes and exclusions are blocked while this job is active.
      await this.guarded(job, tx => finishUnchanged(tx, job.source, job.task.id, scan.commit, baseline.hash))
      return
    }
    // A previous worker may still complete its push. On a plan mismatch, check the
    // original receipt one more time instead of rescanning or pushing different files.
    const mismatch = () => job.task.phase === 'writing_git' ? new AwaitingReceipt() : stale()
    if (job.plan && scan.commit !== job.plan.upstream) throw mismatch()
    if (!job.plan) await this.phase(job, 'validating')
    return this.guarded(job, async (tx) => {
      const token = job.plan?.token ?? job.task.id + '-' + randomUUID()
      const prepared = await planChanges(tx, job.source, scan, token)
      if (job.plan) {
        // A different scan result must never replace an in-flight write with the same receipt.
        if (!isDeepStrictEqual(job.plan, JSON.parse(JSON.stringify(prepared.plan)))) throw mismatch()
        return prepared
      }
      await tx.run(
        `UPDATE market_source_sync_tasks SET upstream_commit=$2,phase='comparing',
        total_count=$3,plan=$4::jsonb,lease_until=$5 WHERE id=CAST($1 AS BIGINT)`,
        [job.task.id, scan.commit, prepared.plan.actions.length, JSON.stringify(prepared.plan), lease()]
      )
      return prepared
    })
  }

  private async writeSnapshot(git: ExternalGit, source: Source, plan: Plan, changes: ExternalSkillChange[]) {
    const receipt = () => git.externalReceipt(source.sourceCode, plan.token, source.lastCommit)
    let commit: string | null
    try {
      commit = await git.syncExternal(source.sourceCode, plan.token, source.lastCommit, changes)
    } catch (error) {
      // A worker can lose its acknowledgement after the ref update has succeeded.
      const verified = await receipt().catch(() => { throw new AwaitingReceipt() })
      if (verified) return verified
      throw error instanceof GitSkillConflict ? error : new AwaitingReceipt()
    }
    // A removal that leaves the tree unchanged can reuse the already verified base.
    if (commit && commit === source.lastCommit) return commit
    const verified = await receipt().catch(() => { throw new AwaitingReceipt() })
    if (!verified) throw new AwaitingReceipt()
    if (verified !== commit) throw new GitSkillConflict()
    return verified
  }

  private async execute(job: Job) {
    if (!this.options) throw unavailable()
    const { source, task } = job
    const git = await this.git(source.kind)
    const receipt = (plan: Plan) => git.externalReceipt(source.sourceCode, plan.token, source.lastCommit)
    if (source.lastCommit) await git.verifyExternalBase?.(source.sourceCode, source.lastCommit)
    if (job.plan && task.phase === 'publishing') {
      if (task.afterCommit !== source.lastCommit && await receipt(job.plan) !== task.afterCommit) throw new AwaitingReceipt()
      const verified = { source, taskId: task.id, plan: job.plan, commit: task.afterCommit }
      return this.guarded(job, (tx) => publishChanges(tx, verified))
    }
    let plan = job.plan
    let commit = plan && task.phase === 'writing_git' ? await receipt(plan) : null
    if (!commit && plan?.verifyOnly) throw new RejectedWrite()
    if (!commit || !plan) {
      const prepared = await this.prepare(job, !source.lastCommit || !!git.verifyExternalBase)
      if (!prepared) return
      plan = prepared.plan
      commit = source.lastCommit
      if (prepared.changes.length) {
        await this.phase(job, 'writing_git')
        const changes = source.kind === 'plugin'
          ? prepared.changes.map(change => ({ ...change, kind: 'plugin' as const }))
          : prepared.changes
        commit = await this.writeSnapshot(git, source, plan, changes)
      }
    }
    const verified = { source, taskId: task.id, plan, commit }
    // A crash at either boundary leaves the durable plan plus the unique Git receipt for recovery.
    await this.guarded(job, (tx) =>
      tx.run(
        `UPDATE market_source_sync_tasks SET phase=$2,after_commit=$3,lease_until=$4
      WHERE id=CAST($1 AS BIGINT)`,
        [task.id, 'publishing', commit, lease()]
      )
    )
    await this.guarded(job, (tx) => publishChanges(tx, verified))
  }

  private async failed(job: Job, error: unknown) {
    await this.db.transaction(async (tx) => {
      const [row] = await tx.rows<{ phase: string; after_commit: string | null; plan: Plan | null }>(
        `SELECT phase,after_commit,plan
        FROM market_source_sync_tasks WHERE id=CAST($1 AS BIGINT) AND worker_id=$2 AND status='running' FOR UPDATE`,
        [job.task.id, job.worker]
      )
      if (!row) return
      // An ambiguous push needs the same token. Only a verified rejection permits a new task.
      const uncertain = row.phase === 'writing_git' && !(error instanceof RejectedWrite || error instanceof GitSkillConflict)
      if (row.plan && (row.phase === 'publishing' || uncertain)) {
        const pending = error instanceof AwaitingReceipt ? { ...row.plan, verifyOnly: true } : row.plan
        await tx.run(
          `UPDATE market_source_sync_tasks SET worker_id=NULL,lease_until=$2,error_message=$3,plan=$4::jsonb
          WHERE id=CAST($1 AS BIGINT)`,
          [
            job.task.id,
            new Date(Date.now() + (uncertain ? 30000 : 10000)),
            uncertain || error instanceof AwaitingReceipt ? '等待核对本地仓库提交。' : '等待重试发布。',
            JSON.stringify(pending),
          ]
        )
        return
      }
      if (row.plan) await recordFailedChanges(tx, job.task.id, job.source, row.plan, safeError(error))
      await tx.run(
        `UPDATE market_source_sync_tasks SET phase='finished',status='failed',finished_at=$2,
        failed_count=total_count,plan=NULL,
        error_message=$3,worker_id=NULL,lease_until=NULL WHERE id=CAST($1 AS BIGINT)`,
        [job.task.id, new Date(), safeError(error)]
      )
      await tx.run("UPDATE market_sources SET sync_status='failed' WHERE id=CAST($1 AS BIGINT)", [job.source.id])
    })
  }

  private async renew(job: Job) {
    await this.db.transaction((tx) =>
      tx.run(
        `UPDATE market_source_sync_tasks SET lease_until=$3
      WHERE id=CAST($1 AS BIGINT) AND worker_id=$2 AND status='running'`,
        [job.task.id, job.worker, lease()]
      )
    )
  }

  async process(id: string, report: (event: string) => void = console.warn) {
    const job = await this.claim(id)
    if (!job) return
    await withAuditUser(job.owner, async () => {
      const timer = setInterval(() => {
        void this.renew(job).catch(() => report('market_sync.renew_failed'))
      }, 30000)
      try {
        await this.execute(job)
      } catch (error) {
        await this.failed(job, error)
      } finally {
        clearInterval(timer)
      }
    })
  }

  async run(signal: AbortSignal, report: (event: string) => void) {
    if (!this.options) return
    const active = new Set<Promise<void>>()
    while (!signal.aborted) {
      try {
        const capacity = 4 - active.size
        if (capacity > 0) {
          const rows = await this.db.transaction((tx) =>
            tx.rows<{ id: string }>(
              `SELECT id FROM market_source_sync_tasks
            WHERE status='pending' OR (status='running' AND lease_until <= $1) ORDER BY id LIMIT $2`,
              [new Date(), capacity]
            )
          )
          for (const row of rows) {
            const work = this.process(String(row.id), report)
              .catch(() => report('market_sync.recovery_failed'))
              .finally(() => active.delete(work))
            active.add(work)
          }
        }
      } catch {
        report('market_sync.poll_failed')
      }
      if (!signal.aborted)
        await delay(1000, undefined, { signal }).catch((error) => {
          if (!signal.aborted) throw error
        })
    }
    await Promise.all(active)
  }
}
