import { effectiveSkillInstallationsSchema, managedSkillWorkIdSchema, systemSkillInstallationSchema, systemSkillMetadataSchema, systemPluginMetadataSchema } from '@agent-server/protocol'
import type {
  ManagedSkill, ManagedSkillApprovalInput, ManagedSkillCatalog, ManagedSkillCreateInput, ManagedSkillInstallInput,
  ManagedSkillInstallation, ManagedSkillUninstallInput, ManagedSkillMarketItem, ManagedSkillPublication, ManagedSkillPublishInput, ManagedSkillUpdateInput,
  ManagedSkillVersion, ProjectSkillInstallation, PublicationOperation,
} from '@agent-server/protocol'
import { lockInstallCatalog } from '../../adapters/persistence/skill-install-git-operations.js'
import { requireProjectSkillStorageOwner } from '../../adapters/persistence/project-skill-owner.js'
import { activate, scopeFields } from './install-state.js'
import { currentResourceToken, currentSkillToken, markResourceChange, systemRevision, systemSkillOwner } from './resource-changes.js'
import { beginDraftWrite, finishDeleting, markDeleting, needsCleanup, setArchived, skillUsage, writeDraft, type DraftCleanup } from './lifecycle.js'
import { storedSystemSkillPath } from './install-paths.js'
import { installTarget } from './install-target.js'
import type { SkillInstallSync } from './install-sync.js'
import type { SkillReference } from './skill-change-plan.js'
import { checkAccess } from '../../adapters/persistence/model.js'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { ServiceError } from '../../service-error.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import {
  categoryKey, cursorKey, packageTransaction, storage, installationView, ownedView, packageRecords, packageKinds, marketPublicationView, skillView, installableVersionView,
  type MarketRow, type OwnedSkill, type PackageKind, type PackageMetadata, type SkillListRow, type SkillRow, type InstallableVersionRow,
} from './records.js'
import { withAuditUser } from '../../audit-actor.js'
import { officialRepositoryUrl } from '../marketplace/links.js'
import {
  cancelJob, claimJob, completeJob, dueJobs, existingJob, failJob, insertJob, latestJob, operationView,
  publicationErrorCode, recordMirror, requestJob, requireLease, targetKey, whileLeased, type PublicationJob,
} from './publication-queue.js'
import { marketBranch } from './draft-branch.js'

export { managedSkillMarketPath } from './package-paths.js'
export type { OwnedSkill } from './records.js'

export type ManagedSkillMarketQuery = { q?: string; category?: string; cursor?: string; limit: number; projectId?: string }
export type PackagePublishInput = ManagedSkillPublishInput
type Publish = PackagePublishInput & { commit: string }
type CheckDraft = (owned: OwnedSkill, commit: string) => Promise<PackageMetadata | void>
type PackageVersion = ManagedSkillVersion & Partial<PackageMetadata>
type PackagePublication = ManagedSkillPublication & Partial<PackageMetadata>
type PackageInstallation = ManagedSkillInstallation & Partial<PackageMetadata>
type PackageMarketItem = Omit<ManagedSkillMarketItem, 'publication' | 'installation'> & {
  publication: PackagePublication
  installation: PackageInstallation | null
}
type PackageCatalog = Omit<ManagedSkillCatalog, 'items'> & { items: PackageMarketItem[] }
export type ReportPublicationFailure = (fields: { requestId: string; code: string; version: number }) => void
export type MirrorVersion = (owned: OwnedSkill, version: PackageVersion, beforePush: () => Promise<void>,
  requestId: string, marketCommit?: string, remote?: string) => Promise<string>
type PublicationTarget = Awaited<ReturnType<ManagedPackageRepository['publicationTarget']>>
type PublicationPlan = Awaited<ReturnType<ManagedPackageRepository['publicationPlan']>>
type VersionApproval = ManagedSkillApprovalInput & Partial<PackageMetadata>
type EffectiveInstallationRow = {
  package_code: string; scope_type: string; source: string; version_number: number | null
  source_commit: string | null; repository_item_id: string | number | null
  package_id?: string | number | null; installation_metadata?: { contentHash?: unknown; sourceCode?: string } | null
}

function effectiveItem(row: EffectiveInstallationRow, projectId?: string) {
  const pin = row.scope_type === 'system' && row.installation_metadata && systemPluginMetadataSchema.safeParse(row.installation_metadata).data
  return {
    skillCode: row.package_code, scope: row.scope_type, source: row.source,
    ...(row.scope_type === 'project' && { projectId }),
    ...(pin && { revision: pin.revision }),
    ...(row.source_commit && { commit: row.source_commit }),
    ...(row.version_number !== null && { version: row.version_number }),
    ...(row.repository_item_id !== null && { itemId: String(row.repository_item_id) }),
  }
}

function publicPluginInfo(metadata: unknown) {
  const pin = systemPluginMetadataSchema.safeParse(metadata)
  if (!pin.success) return {}
  const { revision, sourceName, version, packageVersion, pluginSkills } = pin.data
  return { revision, sourceName, version, packageVersion, pluginSkills }
}

function requiredPackageMetadata({ packageVersion, packageDigest, pluginSkills }: VersionApproval): PackageMetadata {
  if (!packageVersion || packageVersion.length > 64 || !packageDigest || !/^[0-9a-f]{64}$/.test(packageDigest)) {
    throw new ServiceError('PLUGIN_SOURCE_INVALID', 422)
  }
  return { packageVersion, packageDigest, pluginSkills }
}

async function publishOfficialCard(tx: Transaction, skill: SkillRow, version: InstallableVersionRow,
  category: { name: string; key: string }, requestId: string, publishedAt: Date, commit: string, newCardSource?: string) {
  const { marketId, marketCode, kind } = storage(tx)
  const fields = [skill.skill_id, requestId, version.name, version.summary,
    skill.author_name, category.name, category.key, publishedAt, version.version_number, commit]
  if (newCardSource === undefined) {
    await tx.run(`UPDATE market_items SET request_id = $2, title = $3, summary = $4, author_name = substr($5::text, 1, 128),
      category = $6, category_key = $7, published_at = $8, version_number = $9, market_commit = $10, status = 'published'
      WHERE kind = '${kind}' AND ${marketId} = CAST($1 AS BIGINT) AND source_type = 'official'`, fields)
    return
  }
  await tx.run(`INSERT INTO market_items (${marketId}, request_id, title, summary, author_name,
    category, category_key, published_at, version_number, market_commit, tags, source_code, ${marketCode},
    source_type, kind, status, repo_path, repo_path_type)
    VALUES ($1, $2, $3, $4, substr($5::text, 1, 128), $6, $7, $8, $9, $10, $11, $12, $13,
      'official', '${kind}', 'published', NULL, NULL)`, [...fields, [], newCardSource, skill.skill_code])
}

export class ManagedPackageRepository {
  private readonly records
  private readonly fields

  constructor(private readonly database: Database, private readonly kind: PackageKind, private readonly installedSync?: SkillInstallSync) {
    this.records = packageRecords(this.kind)
    this.fields = packageKinds[this.kind]
  }

  protected transaction<T>(actor: Actor, operation: (tx: Transaction) => Promise<T>, projectId?: string,
    catalogLock: boolean | 'shared' = false): Promise<T> {
    return this.database.transaction(async tx => {
      if (catalogLock === 'shared') await tx.rows('SELECT id FROM schema_migrations FOR SHARE')
      else if (catalogLock) await lockInstallCatalog(tx)
      if (projectId !== undefined) {
        // Serialize with project removal before taking account or skill locks.
        const rows = await tx.rows(`SELECT 1 FROM projects WHERE id = CAST($1 AS BIGINT)
          AND owner_user_id = $2 AND personal_owner_id IS NULL AND removed_at IS NULL FOR SHARE`,
        [projectId, actor.userId])
        if (!rows.length) throw new ServiceError('FORBIDDEN', 403)
      }
      await checkAccess(tx, actor, projectId ?? null)
      return operation(packageTransaction(tx, this.kind))
    })
  }

  create(actor: Actor, input: ManagedSkillCreateInput): Promise<OwnedSkill> {
    return withAuditUser(actor.userId, () => this.transaction(actor, async tx => {
      const inserted = await tx.run(`INSERT INTO managed_packages (package_kind, package_code, created_by_user_id, name, summary, icon)
        VALUES ('${this.kind}', $1, $2, $3, $4, $5) ON CONFLICT (package_kind, created_by_user_id, package_code) DO NOTHING`,
      [input.id, actor.userId, input.name, input.summary, input.icon ?? null])
      if (!inserted) throw new ServiceError(`${this.kind.toUpperCase()}_ID_TAKEN`, 409)
      return ownedView(await this.records.itemRow(tx, actor, input.id), this.kind)
    }))
  }

  update(actor: Actor, id: string, input: ManagedSkillUpdateInput, workId?: string): Promise<OwnedSkill> {
    return this.transaction(actor, async tx => {
      const item = await this.records.itemRow(tx, actor, id, true, 'owned', workId)
      await tx.run(`UPDATE managed_packages SET name = $2, summary = $3, icon = $4
        WHERE package_kind = '${this.kind}' AND id = ${this.records.identityParameter()}`,
        [item.skill_id, input.name, input.summary, input.icon ?? null])
      return ownedView(await this.records.itemRow(tx, actor, id), this.kind)
    })
  }

  mine(actor: Actor, archived = false): Promise<ManagedSkill[]> {
    return this.transaction(actor, async tx => {
      const rows = await tx.rows<SkillListRow & { work_id?: string | number; deleting_at?: Date | null }>(
        `SELECT s.package_code AS skill_code, s.name, s.summary, s.icon, u.display_name AS author_name
        , s.id AS work_id, s.deleting_at
        FROM managed_packages s
        JOIN users u ON u.user_id = s.created_by_user_id
        WHERE s.package_kind = '${this.kind}' AND s.created_by_user_id = $1 AND s.archived_at IS ${archived ? 'NOT NULL' : 'NULL'}
        ORDER BY s.updated_at DESC, s.package_code`, [actor.userId])
      return rows.map(row => ({ ...skillView(row), workId: String(row.work_id),
        ...(row.deleting_at ? { deleting: true as const } : {}) }))
    })
  }

  owned(actor: Actor, id: string): Promise<OwnedSkill> {
    return this.transaction(actor, async tx => ownedView(await this.records.itemRow(tx, actor, id), this.kind))
  }

  usage(actor: Actor, code: string) {
    return this.transaction(actor, async tx => {
      const item = await this.records.itemRow(tx, actor, code, false, 'lifecycle')
      return skillUsage(tx, item.skill_id)
    })
  }

  needsDraftCleanup(actor: Actor, code: string, workId: string) {
    return this.transaction(actor, tx => needsCleanup(tx, actor, code, workId))
  }

  async withDraftWrite<T extends { commit: string }>(actor: Actor, code: string, workId: string,
    write: (owned: OwnedSkill) => Promise<T>): Promise<T> {
    await this.transaction(actor, tx => beginDraftWrite(tx, actor, code, workId))
    return this.transaction(actor, tx => writeDraft(tx, actor, code, workId, write))
  }

  archive(actor: Actor, code: string, workId: string) {
    return this.transaction(actor, async tx => {
      await setArchived(tx, actor, code, workId, true)
      await cancelJob(tx, this.kind, workId)
    }, undefined, true)
  }

  restore(actor: Actor, code: string, workId: string) {
    return this.transaction(actor, tx => setArchived(tx, actor, code, workId, false), undefined, true)
  }

  async remove(actor: Actor, id: string, workId?: string, cleanup?: DraftCleanup): Promise<void> {
    if (!workId) throw new ServiceError('INVALID_INPUT', 400)
    await this.transaction(actor, async tx => {
      await markDeleting(tx, actor, id, workId)
      await cancelJob(tx, this.kind, workId)
    }, undefined, true)
    const removed = await this.transaction(actor, tx => finishDeleting(tx, actor, id, workId, cleanup))
    if (!removed) throw new ServiceError('SKILL_DELETE_CONFLICT', 409)
  }

  versions(actor: Actor, id: string): Promise<PackageVersion[]> {
    return this.transaction(actor, async tx => {
      const item = await this.records.itemRow(tx, actor, id)
      return (await tx.rows<InstallableVersionRow>(`SELECT * FROM managed_package_versions
        WHERE package_kind = '${this.kind}' AND package_id = ${this.records.identityParameter()} ORDER BY version_number DESC`, [item.skill_id]))
        .map(installableVersionView)
    })
  }

  version(actor: Actor, id: string, number: number): Promise<PackageVersion> {
    return this.transaction(actor, async tx => {
      const item = await this.records.itemRow(tx, actor, id)
      return installableVersionView(await this.records.installableVersionRow(tx, item.skill_id, number))
    })
  }

  private async latestInstallableVersion(tx: Transaction, id: string) {
    const [latest] = await tx.rows<InstallableVersionRow>(`SELECT * FROM managed_package_versions
      WHERE package_kind = '${this.kind}' AND package_id = ${this.records.identityParameter()} ORDER BY version_number DESC LIMIT 1`, [id])
    return latest
  }

  private async confirmInstallableVersion(tx: Transaction, skill: SkillRow, input: VersionApproval) {
    const id = skill.skill_id
    const plugin = this.kind === 'plugin' ? requiredPackageMetadata(input) : undefined
    const [existing] = await tx.rows<InstallableVersionRow>(`SELECT * FROM managed_package_versions
      WHERE package_kind = '${this.kind}' AND package_id = ${this.records.identityParameter()} AND draft_commit = $2 ORDER BY version_number DESC LIMIT 1`, [id, input.commit])
    if (existing) return existing
    const previous = await this.latestInstallableVersion(tx, id)
    const version = (previous?.version_number ?? 0) + 1
    await tx.run(`INSERT INTO managed_package_versions (package_kind, package_id, version_number, draft_commit, name, summary, icon,
      confirmed_by, confirmed_at${plugin ? ', package_version, package_digest, plugin_skills' : ''})
      VALUES ('${this.kind}', $1, $2, $3, $4, $5, $6, $7, now()${plugin ? ', $8, $9, $10::jsonb' : ''})`,
    [id, version, input.commit, skill.name, skill.summary, skill.icon, skill.author_user_id,
      ...(plugin ? [plugin.packageVersion, plugin.packageDigest, JSON.stringify(plugin.pluginSkills ?? [])] : [])])
    return this.records.installableVersionRow(tx, id, version)
  }

  createVersion(actor: Actor, id: string, input: VersionApproval, workId?: string): Promise<PackageVersion> {
    return this.transaction(actor, async tx => {
      const skill = await this.records.itemRow(tx, actor, id, true, 'owned', workId)
      return installableVersionView(await this.confirmInstallableVersion(tx, skill, input))
    })
  }

  private async reviewInstall(actor: Actor, id: string, commit: string, checkDraft?: CheckDraft,
    projectId?: string, workId?: string) {
    if (!checkDraft) throw new ServiceError('INVALID_INPUT', 400)
    const item = await this.transaction(actor, tx => this.records.itemRow(tx, actor, id, false, 'owned', workId), projectId)
    const metadata = await checkDraft(ownedView(item, this.kind), commit)
    return { item, metadata }
  }

  publication(actor: Actor, id: string): Promise<PackagePublication | null> {
    return this.transaction(actor, async tx => {
      const item = await this.records.itemRow(tx, actor, id)
      const row = await this.records.marketListingStateRow(tx, item.skill_id)
      return row ? marketPublicationView(row) : null
    })
  }

  marketCategories(actor: Actor) {
    return this.transaction(actor, tx => tx.rows<{ id: string; name: string }>(
      'SELECT category_id AS id, name FROM market_categories WHERE enabled ORDER BY sort_order, category_id'))
  }

  private async publicationCategory(tx: Transaction, input: PackagePublishInput) {
    const [row] = await tx.rows<{ name: string; name_key: string }>(`SELECT name, name_key FROM market_categories
      WHERE category_id = $1 AND enabled FOR SHARE`, [input.categoryId])
    if (!row) throw new ServiceError('SKILL_MARKET_CATEGORY_UNAVAILABLE', 409)
    return { id: input.categoryId, name: row.name, key: row.name_key }
  }

  private async publicationTarget(tx: Transaction, actor: Actor, code: string, workId?: string) {
    const [source] = await tx.rows<{ source_code: string; enabled: boolean; git_provider: 'github' | 'gitlab' | null; repo_url: string | null }>(
      `SELECT source_code, enabled, git_provider, repo_url FROM market_sources
        WHERE kind = '${this.kind}' AND source_type = 'official' FOR UPDATE`)
    if (!source) throw new ServiceError('MARKET_OFFICIAL_SOURCE_UNCONFIGURED', 409)
    if (!source.enabled) throw new ServiceError('MARKET_OFFICIAL_SOURCE_DISABLED', 409)
    const owned = await this.records.itemRow(tx, actor, code, true, 'owned', workId)
    const [card] = await tx.rows<{ skill_id: string | number }>(`SELECT ${this.fields.marketId} AS skill_id FROM market_items
      WHERE kind = '${this.kind}' AND source_code = $1 AND ${this.fields.marketCode} = $2 FOR UPDATE`, [source.source_code, code])
    if (card && String(card.skill_id) !== owned.skill_id) {
      throw new ServiceError(this.kind === 'plugin' ? 'MARKET_PLUGIN_CODE_CONFLICT' : 'MARKET_SKILL_CODE_CONFLICT', 409)
    }
    const view = ownedView(owned, this.kind)
    const listing = await this.records.marketListingStateRow(tx, owned.skill_id)
    if (!source.git_provider || !source.repo_url) throw new ServiceError('MARKET_OFFICIAL_SOURCE_UNCONFIGURED', 409)
    const remote = officialRepositoryUrl(source.git_provider, source.repo_url) + '.git'
    const snapshot = { remote, draftPath: view.draftPath,
      listing: listing ? JSON.stringify([listing.request_id, listing.enabled, listing.market_commit, listing.published_at]) : null }
    return { owned, view, listing, source: source.source_code, id: owned.skill_id, owner: actor.userId, code,
      path: view.marketPath, key: targetKey(this.kind, source.source_code, view.marketPath), snapshot }
  }

  private async publicationPlan(tx: Transaction, target: PublicationTarget, input: PackagePublishInput) {
    const category = await this.publicationCategory(tx, input)
    const version = await this.latestInstallableVersion(tx, target.id)
    if (!version) throw new ServiceError('SKILL_INSTALL_REQUIRED', 409)
    if (version.version_number !== input.version) throw new ServiceError('SKILL_LATEST_VERSION_REQUIRED', 409)
    if (!version.first_installed_at) throw new ServiceError('SKILL_INSTALL_REQUIRED', 409)
    return { ...target, category, version, draft: version.draft_commit }
  }

  private async makeVisible(tx: Transaction, plan: PublicationPlan, requestId: string, commit: string, aliases: string[] = []) {
    const { owned, listing, version, category, id, source } = plan
    const reusable = listing?.enabled && listing.version_number === version.version_number
      && listing.category_id === category.id && listing.market_commit === commit
    const publishedAt = reusable ? listing.published_at : new Date(Math.max(Date.now(), (listing?.published_at.getTime() ?? 0) + 1))
    // Batch coalesced receipts so they do not require a round trip per request under the source lock.
    const receipts = [requestId, ...aliases]
    for (let offset = 0; offset < receipts.length; offset += 64) {
      const batch = receipts.slice(offset, offset + 64)
      const values = batch.map((_, index) => `('${this.kind}', $1, $${index + 8}, $2, $3, $4, $5, $6, $7)`)
      await tx.run(`INSERT INTO managed_package_releases (package_kind, package_id, request_id, version_number, market_commit, category,
        category_key, published_at, category_id) VALUES ${values.join(', ')}`,
      [id, version.version_number, commit, category.name, category.key, publishedAt, category.id, ...batch])
    }
    if (reusable) return marketPublicationView(listing)
    await publishOfficialCard(tx, owned, version, category, requestId, publishedAt, commit, listing ? undefined : source)
    return marketPublicationView({ ...version, request_id: requestId, market_commit: commit, category: category.name,
      category_id: category.id, enabled: true, published_at: publishedAt })
  }

  private submitPublication(actor: Actor, code: string, input: PackagePublishInput | Publish, workId?: string, synchronous = false) {
    return withAuditUser(actor.userId, () => this.transaction(actor, async tx => {
      if (!('categoryId' in input)) throw new ServiceError('INVALID_INPUT', 400)
      const target = await this.publicationTarget(tx, actor, code, workId)
      const { id, key, listing } = target
      const prior = await this.records.marketPublicationRow(tx, id, input.requestId)
      if (prior) {
        if (prior.category_id !== input.categoryId || prior.version_number !== input.version
          || ('commit' in input && prior.market_commit !== input.commit)) throw new ServiceError('IDEMPOTENCY_CONFLICT', 409)
        const enabled = !!listing?.enabled && listing.version_number === prior.version_number
          && listing.market_commit === prior.market_commit && listing.category_id === prior.category_id
          && listing.published_at.getTime() === prior.published_at.getTime()
        const recorded = await requestJob(tx, this.kind, id, input.requestId)
        const operation: PublicationOperation = recorded ? operationView(recorded) : { requestId: input.requestId, version: input.version, categoryId: input.categoryId,
          status: 'completed', attemptCount: 0, lastError: null, nextAttemptAt: null }
        return { publication: marketPublicationView({ ...prior, enabled }), operation }
      }
      const current = await existingJob(tx, this.kind, id, input, key, synchronous)
      if (current) return { job: current, operation: operationView(current) }
      const plan = await this.publicationPlan(tx, target, input)
      const reusable = listing?.enabled && listing.version_number === input.version && listing.category_id === input.categoryId
      const commit = 'commit' in input ? input.commit : reusable ? listing.market_commit : undefined
      const job = await insertJob(tx, this.kind, input, plan, commit)
      const publication = commit ? await this.makeVisible(tx, plan, input.requestId, commit) : undefined
      return { job, operation: operationView(job), publication }
    }))
  }

  async enqueuePublication(actor: Actor, code: string, input: PackagePublishInput, workId?: string) {
    return (await this.submitPublication(actor, code, input, workId)).operation
  }

  publicationOperation(actor: Actor, code: string, workId?: string) {
    return this.transaction(actor, async tx => {
      const item = await this.records.itemRow(tx, actor, code, false, 'owned', workId)
      const job = await latestJob(tx, this.kind, item.skill_id)
      return job ? operationView(job) : null
    })
  }

  cancelPublication(actor: Actor, code: string, requestId: string, workId?: string) {
    return withAuditUser(actor.userId, () => this.transaction(actor, async tx => {
      const item = await this.records.itemRow(tx, actor, code, true, 'owned', workId)
      return cancelJob(tx, this.kind, item.skill_id, requestId)
    }))
  }

  private async checkedPlan(tx: Transaction, actor: Actor, job: PublicationJob) {
    const target = await this.publicationTarget(tx, actor, job.resource_code, String(job.resource_id))
    const plan = await this.publicationPlan(tx, target, operationView(job))
    const current = await requireLease(tx, job)
    if (target.source !== job.source_code || target.snapshot.remote !== job.payload.remote
      || target.snapshot.draftPath !== job.payload.draftPath || target.snapshot.listing !== job.payload.listing
      || target.path !== job.target_path || plan.draft !== job.draft_commit || current.active_key !== plan.key) {
      throw new ServiceError('MARKET_ITEM_CHANGED', 409)
    }
    return { plan, current }
  }

  private readonly publishing = new Map<string, Promise<PackagePublication>>()

  private runPublication(row: PublicationJob, mirror: MirrorVersion, synchronous = false) {
    const key = String(row.id)
    const inFlight = this.publishing.get(key)
    if (inFlight) return inFlight
    const run = withAuditUser(row.owner_user_id, () => this.processPublication(row, mirror, synchronous))
      .finally(() => this.publishing.delete(key))
    this.publishing.set(key, run)
    return run
  }

  private async processPublication(row: PublicationJob, mirror: MirrorVersion, synchronous: boolean) {
    const job = await claimJob(this.database, row.id, synchronous)
    if (!job) throw new ServiceError('PUBLICATION_IN_PROGRESS', 409)
    const actor = { userId: job.owner_user_id }
    const check = () => this.transaction(actor, tx => this.checkedPlan(tx, actor, job))
    let commit: string | undefined
    try {
      const { plan } = await check()
      // All remote reads, retries and pushes happen between independent transactions.
      commit = await whileLeased(this.database, job, () => mirror(plan.view, installableVersionView(plan.version),
        async () => { await check() }, job.request_id, job.market_commit ?? undefined, plan.snapshot.remote))
      await recordMirror(this.database, job, commit)
      return await this.transaction(actor, async tx => {
        const { plan, current } = await this.checkedPlan(tx, actor, job)
        const publication = await this.makeVisible(tx, plan, job.request_id, current.market_commit!, current.payload.aliases)
        await completeJob(tx, job)
        return publication
      })
    } catch (error) {
      await failJob(this.database, job, error, commit)
      throw error
    }
  }

  async recoverPublications(mirror: MirrorVersion, limit = 4, report?: ReportPublicationFailure) {
    const jobs = await dueJobs(this.database, this.kind, limit)
    const results = await Promise.allSettled(jobs.map(job => this.runPublication(job, mirror)))
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') return
      const code = publicationErrorCode(result.reason)
      const job = jobs[index]!
      if (code !== 'PUBLICATION_IN_PROGRESS') report?.({ requestId: job.request_id, version: job.version_number, code })
    })
  }

  publish(actor: Actor, code: string, input: Publish, mirror?: undefined, workId?: string): Promise<PackagePublication>
  publish(actor: Actor, code: string, input: PackagePublishInput, mirror: MirrorVersion, workId?: string): Promise<PackagePublication>
  async publish(actor: Actor, code: string, input: PackagePublishInput | Publish, mirror?: MirrorVersion, workId?: string): Promise<PackagePublication> {
    const result = await this.submitPublication(actor, code, input, workId, !!mirror)
    if (result.publication) return result.publication
    if (!mirror || !result.job?.active_key) throw new ServiceError(result.operation.lastError ?? 'MARKET_ITEM_CHANGED', 409)
    return this.runPublication(result.job, mirror, true)
  }

  unlist(actor: Actor, code: string, workId?: string): Promise<PackagePublication | null> {
    return this.transaction(actor, async tx => {
      const { skill_id: id } = await this.records.itemRow(tx, actor, code, true, 'owned', workId)
      await cancelJob(tx, this.kind, id)
      const listingState = await this.records.marketListingStateRow(tx, id)
      if (!listingState) return null
      if (listingState.enabled) {
        await tx.run(`UPDATE market_items SET status = 'unlisted'
          WHERE kind = '${this.kind}' AND ${this.fields.marketId} = CAST($1 AS BIGINT) AND source_type = 'official'`, [id])
      }
      return marketPublicationView({ ...listingState, enabled: false })
    })
  }

  catalog(actor: Actor, query: ManagedSkillMarketQuery): Promise<PackageCatalog> {
    const [time, id] = cursorKey(query.cursor)
    const requested = Number.isSafeInteger(query.limit) ? Math.max(query.limit, 1) : 20
    const limit = Math.min(requested, 100)
    return this.transaction(actor, async tx => {
      const predicate = `${this.records.listingEnabled} AND s.archived_at IS NULL
        AND ($1::text IS NULL OR strpos(lower(v.name), lower($1)) > 0 OR strpos(lower(v.summary), lower($1)) > 0
          OR strpos(lower(s.package_code), lower($1)) > 0 OR strpos(lower(u.display_name), lower($1)) > 0)`
      const base = [query.q?.trim() || null]
      const rows = await tx.rows<MarketRow>(`SELECT r.*, r.package_id AS skill_id, l.${this.fields.marketCode} AS skill_code, ${this.records.listingEnabled} AS enabled, v.name, v.summary, v.icon, u.display_name AS author_name${this.records.marketFields}
        ${this.records.marketFrom} WHERE ${predicate} AND ($2::text IS NULL OR ${this.records.categoryNameKey} = $2)
        AND ($3::timestamptz IS NULL OR (l.published_at, l.${this.fields.marketCode}) < ($3::timestamptz, $4))
        ORDER BY l.published_at DESC, l.${this.fields.marketCode} DESC LIMIT $5`,
      [...base, query.category ? categoryKey(query.category) : null, time, id, limit + 1])
      const categories = await tx.rows<{ category: string }>(`SELECT MIN(${this.records.categoryName}) AS category ${this.records.marketFrom}
        WHERE ${predicate} GROUP BY ${this.records.categoryNameKey} ORDER BY category`, base)
      const page = rows.slice(0, limit)
      const installs = new Map((await this.records.installedRows(tx, actor, page.map(row => String(row.skill_id)), query.projectId))
        .map(row => [row.skill_id, installationView(row)]))
      const last = page.at(-1)
      return { items: page.map(row => ({ skill: skillView(row), publication: marketPublicationView(row),
        installation: installs.get(String(row.skill_id)) ?? null })), categories: categories.map(row => row.category),
      nextCursor: rows.length > limit && last
        ? Buffer.from(JSON.stringify([last.published_at.toISOString(), last.skill_code])).toString('base64url') : null }
    }, query.projectId)
  }

  market(actor: Actor, id: string): Promise<PackageMarketItem> {
    return this.transaction(actor, async tx => {
      const [row] = await tx.rows<MarketRow>(`SELECT r.*, r.package_id AS skill_id, l.${this.fields.marketCode} AS skill_code, ${this.records.listingEnabled} AS enabled, v.name, v.summary, v.icon, u.display_name AS author_name${this.records.marketFields}
        ${this.records.marketFrom} WHERE l.${this.fields.marketCode} = $1 AND ${this.records.listingEnabled} AND s.archived_at IS NULL`,
      [id])
      if (!row) throw new ServiceError('NOT_FOUND', 404)
      const [installation] = await this.records.installedRows(tx, actor, [String(row.skill_id)])
      return { skill: skillView(row), publication: marketPublicationView(row), installation: installation ? installationView(installation) : null }
    })
  }

  installations(actor: Actor, projectId?: string): Promise<PackageInstallation[]> {
    return this.transaction(actor, async tx =>
      (await this.records.installedRows(tx, actor, null, projectId)).map(installationView), projectId)
  }

  // Older databases contain code-only placeholders created during initialization.
  private get systemInstallationFilter() {
    return this.kind === 'skill' ? "scope_type = 'system' AND installation_metadata IS NOT NULL" : "scope_type = 'system'"
  }

  systemInstallations(actor: Actor) {
    return this.transaction(actor, async tx => {
      const rows = await tx.rows<{ code: string; installed_at: Date; installation_metadata: { title?: string; summary?: string } | null }>(
        `SELECT package_code AS code, installed_at, installation_metadata FROM managed_package_installations
          WHERE package_kind = '${this.kind}' AND ${this.systemInstallationFilter} ORDER BY package_code`)
      return rows.map(({ code, installed_at, installation_metadata }) => systemSkillInstallationSchema.parse({
        scope: 'system', source: 'system', installedAt: installed_at.toISOString(),
        ...(this.kind === 'plugin' && publicPluginInfo(installation_metadata)),
        skill: { id: code, name: installation_metadata?.title ?? code, summary: installation_metadata?.summary ?? code },
      }))
    })
  }

  protected effectiveRows(actor: Actor, projectId: string | undefined, view: 'directory' | 'chat',
    expectedToken?: string | null) {
    return this.transaction(actor, async tx => {
      // Hold the shared catalog lock across the token check and version selection.
      if (expectedToken !== undefined && await currentResourceToken(tx, actor.userId, this.kind) !== expectedToken) {
        throw new ServiceError('SKILL_SELECTION_CHANGED', 409)
      }
      // Rank only records visible to this account and the authorized project. Pending Git
      // writes never participate, so a failed replacement cannot hide a usable version.
      // Codex discovers shared installations independently of the project's links.
      const system = view === 'directory' ? ` OR (${this.systemInstallationFilter})` : ''
      const directoryPins = this.kind === 'plugin' ? ', installation_metadata' : ''
      const pins = view === 'chat' ? ', package_id, installation_metadata' : directoryPins
      const columns = `package_code, scope_type, source, version_number, source_commit, repository_item_id${pins}`
      return tx.rows<EffectiveInstallationRow>(`SELECT ${columns}
        FROM (SELECT ${columns},
          ROW_NUMBER() OVER (PARTITION BY package_code ORDER BY
            CASE scope_type WHEN 'project' THEN 1 WHEN 'user' THEN 2 ELSE 3 END) AS priority_number
          FROM managed_package_installations
          WHERE package_kind = '${this.kind}' AND (user_id=$1 OR project_id=CAST($2 AS BIGINT)${system})) ranked
        WHERE priority_number=1 ORDER BY package_code`, [actor.userId, projectId ?? null])
    }, projectId, expectedToken === undefined ? false : 'shared')
  }

  async effectiveInstallations(actor: Actor, projectId?: string) {
    const rows = await this.effectiveRows(actor, projectId, 'directory')
    return effectiveSkillInstallationsSchema.parse({ items: rows.map(row => effectiveItem(row, projectId)) })
  }

  projectInstallations(actor: Actor): Promise<ProjectSkillInstallation[]> {
    return this.transaction(actor, async tx => {
      const rows = await this.records.projectInstallationRows(tx, actor)
      return rows.map(row => ({ ...installationView(row), projectId: String(row.project_id), projectName: row.project_name }))
    })
  }

  ownedInstallation(actor: Actor, code: string, projectId?: string): Promise<PackageInstallation | null> {
    return this.transaction(actor, async tx => {
      const item = await this.records.itemRow(tx, actor, code)
      const [row] = await this.records.installedRows(tx, actor, [item.skill_id], projectId)
      return row ? installationView(row) : null
    }, projectId)
  }

  installation(actor: Actor, id: string, projectId?: string): Promise<PackageInstallation | null> {
    return this.transaction(actor, async tx => {
      const row = await this.records.installedByCode(tx, actor, id, projectId)
      return row ? installationView(row) : null
    }, projectId)
  }

  projectInstallationSource(actor: Actor, id: string, projectId: string) {
    return this.installedSource(actor, id, projectId)
  }

  installedSource(actor: Actor, id: string, projectId?: string) {
    return this.transaction(actor, async tx => {
      const row = await this.records.installedByCode(tx, actor, id, projectId)
      if (!row) throw new ServiceError('NOT_FOUND', 404)
      const item = ownedView(await this.records.itemRow(tx, actor, row.skill_id, false, 'identity'), this.kind)
      const location = row.source === 'mine'
        ? { branch: item.draftBranch, path: item.draftPath }
        : { branch: marketBranch, path: item.marketPath }
      return { ...location, version: row.version_number, commit: row.source_commit }
    }, projectId)
  }

  async install(actor: Actor, id: string, input: ManagedSkillInstallInput, checkDraft?: CheckDraft, projectId?: string, workId?: string): Promise<PackageInstallation> {
    const sync = this.installedSync
    const review = 'approval' in input
      ? await this.reviewInstall(actor, id, input.approval.commit, checkDraft, projectId, workId) : undefined
    const outcome = await this.transaction(actor, async tx => {
      const ownerUserId = sync && projectId ? await requireProjectSkillStorageOwner(tx, actor, projectId) : actor.userId
      // Match the source -> item lock order of publication before planInstall resolves its remote.
      if (sync) await tx.rows(`SELECT source_code FROM market_sources WHERE kind = '${this.kind}' AND source_type = 'official' FOR SHARE`)
      const owned = await this.records.itemRow(tx, actor, id, true, input.source === 'mine' ? 'owned' : 'market', workId)
      const listingState = input.source === 'market' ? await this.records.marketListingStateRow(tx, owned.skill_id) : undefined
      if (input.source === 'market' && !listingState?.enabled) throw new ServiceError('NOT_FOUND', 404)
      if (listingState && 'version' in input && listingState.version_number !== input.version) throw new ServiceError(`${this.kind.toUpperCase()}_VERSION_CHANGED`, 409)
      if (review && (owned.skill_id !== review.item.skill_id || owned.username !== review.item.username
          || owned.draft_commit !== review.item.draft_commit)) {
        throw new ServiceError(this.kind === 'plugin' ? 'PLUGIN_SOURCE_CONFLICT' : 'SKILL_SOURCE_CONFLICT', 409)
      }
      const version = 'version' in input
        ? await this.records.installableVersionRow(tx, owned.skill_id, input.version)
        : await this.confirmInstallableVersion(tx, owned, { ...input.approval, ...review?.metadata })
      const commit = listingState?.market_commit ?? version.draft_commit
      const location = { ownerUserId, projectId, skillKey: owned.skill_id }
      const pin = { source: input.source, version: version.version_number, commit, requestId: listingState?.request_id ?? null }
      const options = { skillCode: id, replacementToken: input.replacementToken }
      if (sync) {
        return { operationId: await sync.planInstall(tx, location, pin, options), version: pin.version, commit }
      }
      const { current } = await installTarget(tx, location, pin, id, options)
      await activate(tx, { ...scopeFields(location), skillCode: id, versionNumber: pin.version, source: pin.source,
        sourceCommit: pin.commit, releaseRequestId: pin.requestId }, current)
      const [installed] = await this.records.installedRows(tx, actor, [owned.skill_id], projectId)
      if (!installed) throw new Error('Managed package installation could not be read after writing')
      return installationView(installed)
    }, projectId, true)
    if (!('operationId' in outcome)) return outcome
    await sync!.run(outcome.operationId)
    const installed = await this.installation(actor, id, projectId)
    if (!installed || installed.version !== outcome.version || installed.commit !== outcome.commit || installed.source !== input.source) {
      throw new ServiceError('SKILL_VERSION_CHANGED', 409)
    }
    return installed
  }

  async uninstall(actor: Actor, id: string, projectId?: string,
    expected?: ManagedSkillUninstallInput): Promise<void> {
    const sync = this.installedSync
    const operationId = await this.transaction(actor, async tx => {
      const active = await this.records.installedByCode(tx, actor, id, projectId)
      if (expected && (active?.source !== expected.expectedSource || active.source_commit !== expected.expectedCommit)) {
        throw new ServiceError('MARKET_INSTALLATION_CHANGED', 409)
      }
      const target = this.records.installationTarget(actor, projectId)
      if (sync) {
        const ownerUserId = projectId ? await requireProjectSkillStorageOwner(tx, actor, projectId) : actor.userId
        const [pending] = active ? [] : await tx.rows<{ package_key: string }>(`SELECT package_key FROM package_install_git_operations
          WHERE package_kind = '${this.kind}' AND scope_type = $1 AND scope_id = $2 AND package_code = $3 AND owner_user_id = $4
            AND kind = 'install' AND status = 'pending' AND source <> 'repository' ORDER BY id DESC LIMIT 1`,
        [target.scope, target.value, id, ownerUserId])
        const skillKey = active?.skill_id ?? pending?.package_key
        if (skillKey) return sync.planRemove(tx, { ownerUserId, projectId, skillKey })
        return
      }
      if (!active) return
      await this.records.itemRow(tx, actor, active.skill_id, true, 'identity')
      const removed = await tx.run(`DELETE FROM managed_package_installations
        WHERE package_kind = '${this.kind}' AND ${target.column} = ${target.parameter} AND package_id = ${this.records.identityParameter(2)}`,
        [target.value, active.skill_id])
      if (removed) await markResourceChange(tx, actor.userId, this.kind)
    }, projectId, true)
    // The committed removal is final. The queue records failed Git cleanup and retries it.
    if (operationId) await sync!.run(operationId).catch(() => undefined)
  }
}

type ChatSkillSource = { reference: SkillReference; sourceCode?: string; systemPath?: string }

function systemChatSource(row: Pick<EffectiveInstallationRow, 'package_code' | 'installation_metadata'>): ChatSkillSource {
  const snapshot = systemSkillMetadataSchema.safeParse(row.installation_metadata)
  if (!snapshot.success) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
  const { itemId, version, commit: sourceCommit, sourceType, skillId, contentHash } = snapshot.data
  const identity = sourceType === 'official' ? { source: 'market', skillId } : { source: 'repository', repositoryItemId: itemId }
  return { systemPath: storedSystemSkillPath(snapshot.data, row.package_code),
    reference: { skillCode: row.package_code, ...identity, version, sourceCommit, contentHash } }
}

export class ManagedSkillRepository extends ManagedPackageRepository {
  constructor(database: Database, installedSync?: SkillInstallSync) {
    super(database, 'skill', installedSync)
  }

  async systemChatSkillSources(actor: Actor, expectedToken?: string | null): Promise<ChatSkillSource[]> {
    return this.transaction(actor, async tx => {
      if (expectedToken !== undefined && await currentSkillToken(tx, systemSkillOwner) !== expectedToken) {
        throw new ServiceError('SKILL_SELECTION_CHANGED', 409)
      }
      const rows = await tx.rows<Pick<EffectiveInstallationRow, 'package_code' | 'installation_metadata'>>(
        `SELECT package_code, installation_metadata FROM managed_package_installations
         WHERE package_kind='skill' AND scope_type='system' AND ${systemRevision(tx)} IS NOT NULL ORDER BY package_code`)
      return rows.map(systemChatSource)
    }, undefined, 'shared')
  }

  async effectiveChatSkills(actor: Actor, projectId?: string, expectedToken?: string | null): Promise<SkillReference[]> {
    return (await this.chatSkillSources(actor, projectId, expectedToken)).map(item => item.reference)
  }

  async chatSkillSources(actor: Actor, projectId?: string, expectedToken?: string | null): Promise<ChatSkillSource[]> {
    const rows = await this.effectiveRows(actor, projectId, 'chat', expectedToken)
    return rows.map(row => {
      const pin = effectiveSkillInstallationsSchema.shape.items.element.safeParse(effectiveItem(row, projectId))
      if (!pin.success) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
      if (pin.data.source === 'system') throw new ServiceError('SKILL_SOURCE_INVALID', 422)
      const { skillCode, source, version, commit: sourceCommit } = pin.data
      if (pin.data.source === 'repository') {
        // Only the installation snapshot describes this pin. Its market card may already have advanced.
        const hash = row.installation_metadata?.contentHash
        const reference: SkillReference = { skillCode, source, version, sourceCommit, repositoryItemId: pin.data.itemId,
          ...(typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) && { contentHash: hash }) }
        return { reference, sourceCode: row.installation_metadata?.sourceCode }
      }
      const id = managedSkillWorkIdSchema.safeParse(String(row.package_id))
      if (!id.success) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
      const hash = row.installation_metadata?.contentHash
      if (row.installation_metadata != null && (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))) {
        throw new ServiceError('SKILL_SOURCE_INVALID', 422)
      }
      const reference: SkillReference = { skillCode, source, version, sourceCommit, skillId: id.data,
        ...(typeof hash === 'string' && { contentHash: hash }) }
      return { reference, sourceCode: undefined }
    })
  }
}
