import { effectiveSkillInstallationsSchema } from '@agent-server/protocol'
import type {
  ManagedPackageVersionPublishInput, ManagedSkill, ManagedSkillApprovalInput, ManagedSkillCatalog, ManagedSkillCreateInput, ManagedSkillInstallInput,
  ManagedSkillInstallation, ManagedSkillUninstallInput, ManagedSkillMarketItem, ManagedSkillPublication, ManagedSkillPublishInput, ManagedSkillUpdateInput,
  ManagedSkillVersion, ProjectSkillInstallation,
} from '@agent-server/protocol'
import { lockInstallCatalog } from '../../adapters/persistence/skill-install-git-operations.js'
import { requireProjectSkillStorageOwner } from '../../adapters/persistence/project-skill-owner.js'
import { activate, scopeFields } from './install-state.js'
import { beginDraftWrite, finishDeleting, markDeleting, needsCleanup, setArchived, skillUsage, writeDraft, type DraftCleanup } from './lifecycle.js'
import { installTarget } from './install-target.js'
import type { SkillInstallSync } from './install-sync.js'
import { checkAccess } from '../../adapters/persistence/model.js'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { ServiceError } from '../../service-error.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import {
  categoryKey, cursorKey, installationView, ownedView, packageRecords, packageTables, marketPublicationView, skillView, installableVersionView,
  type MarketRow, type OwnedSkill, type PackageKind, type PackageMetadata, type SkillListRow, type SkillRow, type InstallableVersionRow,
} from './records.js'
import { withAuditUser } from '../../audit-actor.js'
import { marketBranch } from './draft-branch.js'

export { managedSkillMarketPath } from './package-paths.js'
export type { OwnedSkill } from './records.js'

export type ManagedSkillMarketQuery = { q?: string; category?: string; cursor?: string; limit: number; projectId?: string }
export type PackagePublishInput = ManagedSkillPublishInput | ManagedPackageVersionPublishInput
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
type MirrorVersion = (owned: OwnedSkill, version: PackageVersion) => Promise<string>
type VersionApproval = ManagedSkillApprovalInput & Partial<PackageMetadata>

function sameApproval(version: InstallableVersionRow, item: SkillRow, input: VersionApproval): boolean {
  return version.draft_commit === input.commit && version.name === item.name && version.summary === item.summary
    && version.icon === item.icon && version.scenario === input.scenario && version.trial_result === input.result
}

function requiredPackageMetadata({ packageVersion, packageDigest }: VersionApproval): PackageMetadata {
  if (!packageVersion || packageVersion.length > 64 || !packageDigest || !/^[0-9a-f]{64}$/.test(packageDigest)) {
    throw new ServiceError('PLUGIN_SOURCE_INVALID', 422)
  }
  return { packageVersion, packageDigest }
}

async function publishOfficialCard(tx: Transaction, skill: SkillRow, version: InstallableVersionRow,
  category: { name: string; key: string }, requestId: string, publishedAt: Date, commit: string, newCardSource?: string) {
  const fields = [skill.skill_id, requestId, version.name, version.summary,
    skill.author_name, category.name, category.key, publishedAt, version.version_number, commit]
  if (newCardSource === undefined) {
    await tx.run(`UPDATE market_items SET request_id = $2, title = $3, summary = $4, author_name = substr($5::text, 1, 128),
      category = $6, category_key = $7, published_at = $8, version_number = $9, market_commit = $10, status = 'published'
      WHERE skill_id = CAST($1 AS BIGINT) AND source_type = 'official'`, fields)
    return
  }
  await tx.run(`INSERT INTO market_items (skill_id, request_id, title, summary, author_name,
    category, category_key, published_at, version_number, market_commit, tags, source_code, skill_code,
    source_type, kind, status, repo_path, repo_path_type)
    VALUES ($1, $2, $3, $4, substr($5::text, 1, 128), $6, $7, $8, $9, $10, $11, $12, $13,
      'official', 'skill', 'published', NULL, NULL)`, [...fields, [], newCardSource, skill.skill_code])
}

export class ManagedPackageRepository {
  private readonly records
  private readonly tables

  constructor(private readonly database: Database, private readonly kind: PackageKind, private readonly installedSync?: SkillInstallSync) {
    this.records = packageRecords(this.kind)
    this.tables = packageTables[this.kind]
  }

  private transaction<T>(actor: Actor, operation: (tx: Transaction) => Promise<T>, projectId?: string, projectInstalledFiles = false): Promise<T> {
    return this.database.transaction(async tx => {
      if (projectInstalledFiles) await lockInstallCatalog(tx)
      if (projectId !== undefined) {
        if (this.kind !== 'skill') throw new ServiceError('INVALID_INPUT', 400)
        // Serialize with project removal before taking account or skill locks.
        const rows = await tx.rows(`SELECT 1 FROM projects WHERE id = CAST($1 AS BIGINT)
          AND owner_user_id = $2 AND personal_owner_id IS NULL AND removed_at IS NULL FOR SHARE`,
        [projectId, actor.userId])
        if (!rows.length) throw new ServiceError('FORBIDDEN', 403)
      }
      await checkAccess(tx, actor, projectId ?? null)
      return operation(tx)
    })
  }

  create(actor: Actor, input: ManagedSkillCreateInput): Promise<OwnedSkill> {
    return withAuditUser(actor.userId, () => this.transaction(actor, async tx => {
      const conflict = this.kind === 'skill' ? 'created_by_user_id, skill_code' : 'plugin_id'
      const inserted = await tx.run(`INSERT INTO ${this.tables.items} (${this.tables.code}, ${this.tables.author}, name, summary, icon)
        VALUES ($1, $2, $3, $4, $5) ON CONFLICT (${conflict}) DO NOTHING`,
      [input.id, actor.userId, input.name, input.summary, input.icon ?? null])
      if (!inserted) throw new ServiceError(`${this.kind.toUpperCase()}_ID_TAKEN`, 409)
      return ownedView(await this.records.itemRow(tx, actor, input.id), this.kind)
    }))
  }

  update(actor: Actor, id: string, input: ManagedSkillUpdateInput, workId?: string): Promise<OwnedSkill> {
    return this.transaction(actor, async tx => {
      const item = await this.records.itemRow(tx, actor, id, true, 'owned', workId)
      await tx.run(`UPDATE ${this.tables.items} SET name = $2, summary = $3, icon = $4 WHERE ${this.tables.identity} = ${this.records.identityParameter()}`,
        [item.skill_id, input.name, input.summary, input.icon ?? null])
      return ownedView(await this.records.itemRow(tx, actor, id), this.kind)
    })
  }

  mine(actor: Actor, archived = false): Promise<ManagedSkill[]> {
    return this.transaction(actor, async tx => {
      const skill = this.kind === 'skill'
      const rows = await tx.rows<SkillListRow & { work_id?: string | number; deleting_at?: Date | null }>(
        `SELECT s.${this.tables.code} AS skill_code, s.name, s.summary, s.icon, u.display_name AS author_name
        ${skill ? ', s.id AS work_id, s.deleting_at' : ''}
        FROM ${this.tables.items} s
        JOIN users u ON u.user_id = s.${this.tables.author}
        WHERE s.${this.tables.author} = $1 AND s.archived_at IS ${skill && archived ? 'NOT NULL' : 'NULL'}
        ORDER BY s.updated_at DESC, s.${this.tables.code}`, [actor.userId])
      return rows.map(row => skill ? { ...skillView(row), workId: String(row.work_id),
        ...(row.deleting_at ? { deleting: true as const } : {}) } : skillView(row))
    })
  }

  owned(actor: Actor, id: string): Promise<OwnedSkill> {
    return this.transaction(actor, async tx => ownedView(await this.records.itemRow(tx, actor, id), this.kind))
  }

  private requireSkill() {
    if (this.kind !== 'skill') throw new ServiceError('INVALID_INPUT', 400)
  }

  usage(actor: Actor, code: string) {
    this.requireSkill()
    return this.transaction(actor, async tx => {
      const item = await this.records.itemRow(tx, actor, code, false, 'lifecycle')
      return skillUsage(tx, item.skill_id)
    })
  }

  needsDraftCleanup(actor: Actor, code: string, workId: string) {
    this.requireSkill()
    return this.transaction(actor, tx => needsCleanup(tx, actor, code, workId))
  }

  async withDraftWrite<T extends { commit: string }>(actor: Actor, code: string, workId: string,
    write: (owned: OwnedSkill) => Promise<T>): Promise<T> {
    this.requireSkill()
    await this.transaction(actor, tx => beginDraftWrite(tx, actor, code, workId))
    return this.transaction(actor, tx => writeDraft(tx, actor, code, workId, write))
  }

  archive(actor: Actor, code: string, workId: string) {
    this.requireSkill()
    return this.transaction(actor, tx => setArchived(tx, actor, code, workId, true), undefined, true)
  }

  restore(actor: Actor, code: string, workId: string) {
    this.requireSkill()
    return this.transaction(actor, tx => setArchived(tx, actor, code, workId, false), undefined, true)
  }

  async remove(actor: Actor, id: string, workId?: string, cleanup?: DraftCleanup): Promise<void> {
    if (this.kind === 'skill') {
      if (!workId) throw new ServiceError('INVALID_INPUT', 400)
      await this.transaction(actor, tx => markDeleting(tx, actor, id, workId), undefined, true)
      const removed = await this.transaction(actor, tx => finishDeleting(tx, actor, id, workId, cleanup))
      if (!removed) throw new ServiceError('SKILL_DELETE_CONFLICT', 409)
      return
    }
    return this.transaction(actor, async tx => {
      const item = await this.records.itemRow(tx, actor, id, true)
      if ((await this.records.marketListingStateRow(tx, item.skill_id))?.enabled) throw new ServiceError('PLUGIN_STILL_PUBLISHED', 409)
      const [installation] = await tx.rows('SELECT 1 FROM managed_plugin_installations WHERE plugin_id = $1 LIMIT 1', [id])
      if (installation) throw new ServiceError('PLUGIN_STILL_INSTALLED', 409)
      await tx.run('UPDATE managed_plugins SET archived_at = now() WHERE plugin_id = $1', [id])
    })
  }

  versions(actor: Actor, id: string): Promise<PackageVersion[]> {
    return this.transaction(actor, async tx => {
      const item = await this.records.itemRow(tx, actor, id)
      return (await tx.rows<InstallableVersionRow>(`SELECT * FROM ${this.tables.installableVersions} WHERE ${this.tables.id} = ${this.records.identityParameter()} ORDER BY version_number DESC`, [item.skill_id]))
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
    const [latest] = await tx.rows<InstallableVersionRow>(`SELECT * FROM ${this.tables.installableVersions}
      WHERE ${this.tables.id} = ${this.records.identityParameter()} ORDER BY version_number DESC LIMIT 1`, [id])
    return latest
  }

  private async confirmInstallableVersion(tx: Transaction, skill: SkillRow, input: VersionApproval) {
    const id = skill.skill_id
    const plugin = this.kind === 'plugin' ? requiredPackageMetadata(input) : undefined
    if (plugin) {
      const [existing] = await tx.rows<InstallableVersionRow>(`SELECT * FROM ${this.tables.installableVersions} WHERE ${this.tables.id} = ${this.records.identityParameter()}
        AND package_version = $2`, [id, plugin.packageVersion])
      if (existing) {
        if (existing.package_digest === plugin.packageDigest && sameApproval(existing, skill, input)) return existing
        throw new ServiceError('PLUGIN_PACKAGE_VERSION_TAKEN', 409)
      }
    } else {
      const [existing] = await tx.rows<InstallableVersionRow>(`SELECT * FROM ${this.tables.installableVersions} WHERE ${this.tables.id} = ${this.records.identityParameter()}
        AND draft_commit = $2 ORDER BY version_number DESC LIMIT 1`, [id, input.commit])
      if (existing) return existing
    }
    const previous = await this.latestInstallableVersion(tx, id)
    const version = (previous?.version_number ?? 0) + 1
    await tx.run(`INSERT INTO ${this.tables.installableVersions} (${this.tables.id}, version_number, draft_commit, name, summary, icon,
      scenario, trial_result, confirmed_by, confirmed_at${plugin ? ', package_version, package_digest' : ''})
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now()${plugin ? ', $10, $11' : ''})`,
    [id, version, input.commit, skill.name, skill.summary, skill.icon, input.scenario, input.result, skill.author_user_id,
      ...(plugin ? [plugin.packageVersion, plugin.packageDigest] : [])])
    return this.records.installableVersionRow(tx, id, version)
  }

  createVersion(actor: Actor, id: string, input: VersionApproval, workId?: string): Promise<PackageVersion> {
    return this.transaction(actor, async tx => {
      const skill = await this.records.itemRow(tx, actor, id, true, 'owned', workId)
      return installableVersionView(await this.confirmInstallableVersion(tx, skill, input))
    })
  }

  private async resolveInstallableVersion(tx: Transaction, owned: SkillRow,
    input: { version: number } | { approval: ManagedSkillApprovalInput }, checkDraft?: CheckDraft) {
    if ('version' in input) return this.records.installableVersionRow(tx, owned.skill_id, input.version)
    if (this.kind !== 'skill' || !checkDraft) throw new ServiceError('INVALID_INPUT', 400)
    await checkDraft(ownedView(owned, this.kind), input.approval.commit)
    return this.confirmInstallableVersion(tx, owned, input.approval)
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
      'SELECT category_id AS id, name FROM skill_market_categories WHERE enabled ORDER BY sort_order, category_id'))
  }

  private async publicationCategory(tx: Transaction, input: PackagePublishInput) {
    if (!('categoryId' in input)) return { id: undefined, name: input.category, key: categoryKey(input.category) }
    const [row] = await tx.rows<{ name: string; name_key: string }>(`SELECT name, name_key FROM skill_market_categories
      WHERE category_id = $1 AND enabled FOR SHARE`, [input.categoryId])
    if (!row) throw new ServiceError('SKILL_MARKET_CATEGORY_UNAVAILABLE', 409)
    return { id: input.categoryId, name: row.name, key: row.name_key }
  }

  private async lockOfficialSkillSource(tx: Transaction) {
    const [source] = await tx.rows<{ source_code: string; enabled: boolean }>(
      "SELECT source_code, enabled FROM market_sources WHERE kind = 'skill' AND source_type = 'official' FOR UPDATE")
    if (!source) throw new ServiceError('MARKET_OFFICIAL_SOURCE_UNCONFIGURED', 409)
    if (!source.enabled) throw new ServiceError('MARKET_OFFICIAL_SOURCE_DISABLED', 409)
    return source.source_code
  }

  private async publicationTarget(tx: Transaction, actor: Actor, code: string, workId?: string) {
    // Serialize competing authors on the source before either can mirror the shared market path.
    const source = this.kind === 'skill' ? await this.lockOfficialSkillSource(tx) : undefined
    const owned = await this.records.itemRow(tx, actor, code, true, 'owned', workId)
    if (source) {
      const [card] = await tx.rows<{ skill_id: string | number }>(`SELECT skill_id FROM market_items
        WHERE source_code = $1 AND skill_code = $2 FOR UPDATE`, [source, code])
      if (card && String(card.skill_id) !== owned.skill_id) throw new ServiceError('MARKET_SKILL_CODE_CONFLICT', 409)
    }
    return { source, owned }
  }

  publish(actor: Actor, code: string, input: Publish, mirror?: undefined, workId?: string): Promise<PackagePublication>
  publish(actor: Actor, code: string, input: PackagePublishInput, mirror: MirrorVersion, workId?: string): Promise<PackagePublication>
  publish(actor: Actor, code: string, input: PackagePublishInput | Publish, mirror?: MirrorVersion, workId?: string): Promise<PackagePublication> {
    return this.transaction(actor, async tx => {
      if ((this.kind === 'skill') !== ('categoryId' in input)) throw new ServiceError('INVALID_INPUT', 400)
      const { source, owned } = await this.publicationTarget(tx, actor, code, workId)
      const id = owned.skill_id
      const priorPublication = await this.records.marketPublicationRow(tx, id, input.requestId)
      const listingState = await this.records.marketListingStateRow(tx, id)
      if (priorPublication) {
        const matchesCategory = 'categoryId' in input ? priorPublication.category_id === input.categoryId : priorPublication.category === input.category
        if (priorPublication.version_number !== input.version || !matchesCategory
          || ('commit' in input && priorPublication.market_commit !== input.commit)) {
          throw new ServiceError('IDEMPOTENCY_CONFLICT', 409)
        }
        const samePublication = this.kind === 'skill' && listingState && listingState.version_number === priorPublication.version_number
          && listingState.market_commit === priorPublication.market_commit && listingState.category_id === priorPublication.category_id
          && listingState.published_at.getTime() === priorPublication.published_at.getTime()
        return marketPublicationView({ ...priorPublication, enabled: !!(listingState?.enabled && (listingState.request_id === input.requestId || samePublication)) })
      }
      const category = await this.publicationCategory(tx, input)
      const version = this.kind === 'skill' ? await this.latestInstallableVersion(tx, id) : await this.records.installableVersionRow(tx, id, input.version)
      if (!version) throw new ServiceError('SKILL_INSTALL_REQUIRED', 409)
      if (version.version_number !== input.version) throw new ServiceError('SKILL_LATEST_VERSION_REQUIRED', 409)
      if (this.kind === 'skill' && !version.first_installed_at) throw new ServiceError('SKILL_INSTALL_REQUIRED', 409)
      if (this.kind === 'plugin' && !listingState) {
        await tx.rows("SELECT source_code FROM market_sources WHERE kind = 'plugin' AND source_type = 'official' FOR SHARE")
      }
      const reusablePublication = this.kind === 'skill' && listingState?.enabled && listingState.version_number === version.version_number
        && listingState.category_id === category.id && (!('commit' in input) || listingState.market_commit === input.commit) ? listingState : undefined
      const commit = reusablePublication?.market_commit ?? ('commit' in input ? input.commit : await mirror!(ownedView(owned, this.kind), installableVersionView(version)))
      const publishedAt = reusablePublication?.published_at ?? new Date(Math.max(Date.now(), (listingState?.published_at.getTime() ?? 0) + 1))
      await tx.run(`INSERT INTO ${this.tables.marketPublications} (${this.tables.id}, request_id, version_number, market_commit, category,
        category_key, published_at${category.id ? ', category_id' : ''}) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz${category.id ? ', $8' : ''})`,
      [id, input.requestId, version.version_number, commit, category.name, category.key, publishedAt, ...(category.id ? [category.id] : [])])
      // A second request ID remembers its result without moving the listing or writing to Git again.
      if (reusablePublication) return marketPublicationView(reusablePublication)
      if (this.kind === 'skill') {
        await publishOfficialCard(tx, owned, version, category, input.requestId, publishedAt, commit, listingState ? undefined : source)
      } else if (listingState) {
        await tx.run(`UPDATE managed_plugin_listings SET request_id = $2, enabled = true, published_at = $3::timestamptz
          WHERE plugin_id = $1`, [id, input.requestId, publishedAt])
      } else {
        await tx.run(`INSERT INTO managed_plugin_listings (plugin_id, request_id, enabled, published_at)
          VALUES ($1, $2, true, $3::timestamptz)`, [id, input.requestId, publishedAt])
      }
      return marketPublicationView({ ...version, request_id: input.requestId, market_commit: commit, category: category.name, category_id: category.id,
        enabled: true, published_at: publishedAt })
    })
  }

  unlist(actor: Actor, code: string, workId?: string): Promise<PackagePublication | null> {
    return this.transaction(actor, async tx => {
      const { skill_id: id } = await this.records.itemRow(tx, actor, code, true, 'owned', workId)
      const listingState = await this.records.marketListingStateRow(tx, id)
      if (!listingState) return null
      if (listingState.enabled) {
        if (this.kind === 'skill') {
          await tx.run(`UPDATE market_items SET status = 'unlisted'
            WHERE skill_id = CAST($1 AS BIGINT) AND source_type = 'official'`, [id])
        } else {
          await tx.run('UPDATE managed_plugin_listings SET enabled = false WHERE plugin_id = $1', [id])
        }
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
          OR strpos(lower(s.${this.tables.code}), lower($1)) > 0 OR strpos(lower(u.display_name), lower($1)) > 0)`
      const base = [query.q?.trim() || null]
      const rows = await tx.rows<MarketRow>(`SELECT r.*, r.${this.tables.id} AS skill_id, l.${this.tables.code} AS skill_code, ${this.records.listingEnabled} AS enabled, v.name, v.summary, v.icon, u.display_name AS author_name${this.records.marketFields}
        ${this.records.marketFrom} WHERE ${predicate} AND ($2::text IS NULL OR ${this.records.categoryNameKey} = $2)
        AND ($3::timestamptz IS NULL OR (l.published_at, l.${this.tables.code}) < ($3::timestamptz, $4))
        ORDER BY l.published_at DESC, l.${this.tables.code} DESC LIMIT $5`,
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
      const [row] = await tx.rows<MarketRow>(`SELECT r.*, r.${this.tables.id} AS skill_id, l.${this.tables.code} AS skill_code, ${this.records.listingEnabled} AS enabled, v.name, v.summary, v.icon, u.display_name AS author_name${this.records.marketFields}
        ${this.records.marketFrom} WHERE l.${this.tables.code} = $1 AND ${this.records.listingEnabled} AND s.archived_at IS NULL`,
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

  effectiveInstallations(actor: Actor, projectId?: string) {
    if (this.kind !== 'skill') throw new ServiceError('INVALID_INPUT', 400)
    return this.transaction(actor, async tx => {
      // Rank only records visible to this account and the authorized project. Pending Git
      // writes never participate, so a failed replacement cannot hide a usable version.
      const rows = await tx.rows<{
        skill_code: string; scope_type: string; source: string; version_number: number | null
        source_commit: string | null; repository_item_id: string | number | null
      }>(`SELECT skill_code, scope_type, source, version_number, source_commit, repository_item_id
        FROM (SELECT skill_code, scope_type, source, version_number, source_commit, repository_item_id,
          ROW_NUMBER() OVER (PARTITION BY skill_code ORDER BY
            CASE scope_type WHEN 'project' THEN 1 WHEN 'user' THEN 2 ELSE 3 END) AS priority_number
          FROM managed_skill_installations
          WHERE user_id=$1 OR project_id=CAST($2 AS BIGINT) OR scope_type='system') ranked
        WHERE priority_number=1 ORDER BY skill_code`, [actor.userId, projectId ?? null])
      const items = rows.map(row => ({
        skillCode: row.skill_code, scope: row.scope_type, source: row.source,
        ...(row.scope_type === 'project' && { projectId }),
        ...(row.source_commit && { commit: row.source_commit }),
        ...(row.version_number !== null && { version: row.version_number }),
        ...(row.repository_item_id !== null && { itemId: String(row.repository_item_id) }),
      }))
      return effectiveSkillInstallationsSchema.parse({ items })
    }, projectId)
  }

  projectInstallations(actor: Actor): Promise<ProjectSkillInstallation[]> {
    if (this.kind !== 'skill') throw new ServiceError('INVALID_INPUT', 400)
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
    const outcome = await this.transaction(actor, async tx => {
      const ownerUserId = sync && projectId ? await requireProjectSkillStorageOwner(tx, actor, projectId) : actor.userId
      // Match the source -> item lock order of publication before planInstall resolves its remote.
      if (sync) await tx.rows("SELECT source_code FROM market_sources WHERE kind = 'skill' AND source_type = 'official' FOR SHARE")
      const owned = await this.records.itemRow(tx, actor, id, true, input.source === 'mine' ? 'owned' : 'market', workId)
      const listingState = input.source === 'market' ? await this.records.marketListingStateRow(tx, owned.skill_id) : undefined
      if (input.source === 'market' && !listingState?.enabled) throw new ServiceError('NOT_FOUND', 404)
      if (listingState && 'version' in input && listingState.version_number !== input.version) throw new ServiceError(`${this.kind.toUpperCase()}_VERSION_CHANGED`, 409)
      const version = await this.resolveInstallableVersion(tx, owned, input, checkDraft)
      const commit = listingState?.market_commit ?? version.draft_commit
      const location = { ownerUserId, projectId, skillKey: owned.skill_id }
      const pin = { source: input.source, version: version.version_number, commit, requestId: listingState?.request_id ?? null }
      const options = { skillCode: id, replacementToken: input.replacementToken }
      if (sync) {
        return { operationId: await sync.planInstall(tx, location, pin, options), version: pin.version, commit }
      }
      if (this.kind === 'skill') {
        const { current } = await installTarget(tx, location, pin, id, options)
        await activate(tx, { ...scopeFields(location), skillCode: id, versionNumber: pin.version, source: pin.source,
          sourceCommit: pin.commit, releaseRequestId: pin.requestId }, current)
      } else {
        const target = this.records.installationTarget(actor, projectId)
        const [existing] = await this.records.installedRows(tx, actor, [id], projectId)
        if (existing?.version_number === version.version_number) return installationView(existing)
        const keys = [target.value, id, version.version_number, input.source, commit, listingState?.request_id ?? null]
        if (existing) {
          await tx.run(`UPDATE ${this.tables.installations} SET version_number = $3, source = $4, source_commit = $5,
            release_request_id = $6, installed_at = now() WHERE ${target.column} = ${target.parameter} AND ${this.tables.id} = $2`, keys)
        } else {
          await tx.run(`INSERT INTO ${this.tables.installations} (${target.column}, ${this.tables.id}, version_number,
            source, source_commit, release_request_id, installed_at) VALUES (${target.parameter}, $2, $3, $4, $5, $6, now())`, keys)
        }
      }
      const [installed] = await this.records.installedRows(tx, actor, [owned.skill_id], projectId)
      if (!installed) throw new Error('Managed package installation could not be read after writing')
      return installationView(installed)
    }, projectId, this.kind === 'skill')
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
        const [pending] = active ? [] : await tx.rows<{ skill_key: string }>(`SELECT skill_key FROM skill_install_git_operations
          WHERE scope_type = $1 AND scope_id = $2 AND skill_code = $3 AND owner_user_id = $4
            AND kind = 'install' AND status = 'pending' AND source <> 'repository' ORDER BY id DESC LIMIT 1`,
        [target.scope, target.value, id, ownerUserId])
        const skillKey = active?.skill_id ?? pending?.skill_key
        if (skillKey) return sync.planRemove(tx, { ownerUserId, projectId, skillKey })
        return
      }
      if (!active) return
      await this.records.itemRow(tx, actor, active.skill_id, true, 'identity')
      await tx.run(`DELETE FROM ${this.tables.installations} WHERE ${target.column} = ${target.parameter} AND ${this.tables.id} = ${this.records.identityParameter(2)}`,
        [target.value, active.skill_id])
    }, projectId, this.kind === 'skill')
    if (operationId) await sync!.run(operationId)
  }
}

export class ManagedSkillRepository extends ManagedPackageRepository {
  constructor(database: Database, installedSync?: SkillInstallSync) {
    super(database, 'skill', installedSync)
  }
}
