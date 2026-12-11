import type {
  ManagedPackageVersionPublishInput, ManagedSkill, ManagedSkillApprovalInput, ManagedSkillCatalog, ManagedSkillCreateInput, ManagedSkillInstallInput,
  ManagedSkillInstallation, ManagedSkillMarketItem, ManagedSkillPublication, ManagedSkillPublishInput, ManagedSkillUpdateInput,
  ManagedSkillVersion, ProjectSkillInstallation,
} from '@agent-server/protocol'
import { lockInstallCatalog } from '../../adapters/persistence/skill-install-git-operations.js'
import { requireProjectSkillStorageOwner } from '../../adapters/persistence/project-skill-owner.js'
import type { SkillInstallSync } from './install-sync.js'
import { checkAccess } from '../../adapters/persistence/model.js'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { ServiceError } from '../../service-error.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import {
  categoryKey, cursorKey, installationView, ownedView, packageRecords, packageTables, marketPublicationView, skillView, installableVersionView,
  type MarketRow, type OwnedSkill, type PackageKind, type PackageMetadata, type SkillRow, type InstallableVersionRow,
} from './records.js'
import { ensureDraftSpace, migrateDraftSpaces, type MoveDraftSpace } from './draft-spaces.js'
import { marketBranch } from './draft-branch.js'

export { managedSkillMarketPath } from './draft-spaces.js'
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
  category: { name: string; key: string }, requestId: string, publishedAt: Date, newCardSource?: string) {
  const fields = [skill.skill_id, requestId, version.name, version.summary,
    skill.author_name, category.name, category.key, publishedAt]
  if (newCardSource === undefined) {
    await tx.run(`UPDATE market_items SET request_id = $2, title = $3, summary = $4, author_name = substr($5::text, 1, 128),
      category = $6, category_key = $7, published_at = $8, status = 'published'
      WHERE skill_id = $1 AND source_type = 'official'`, fields)
    return
  }
  await tx.run(`INSERT INTO market_items (skill_id, request_id, title, summary, author_name,
    category, category_key, published_at, tags, source_code, source_type, kind, status, repo_path, repo_path_type)
    VALUES ($1, $2, $3, $4, substr($5::text, 1, 128), $6, $7, $8, $9, $10,
      'official', 'skill', 'published', NULL, NULL)`, [...fields, [], newCardSource])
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

  migrateDraftSpaces(move: MoveDraftSpace, actor?: Actor) {
    return migrateDraftSpaces(this.database, move, actor)
  }

  create(actor: Actor, input: ManagedSkillCreateInput): Promise<OwnedSkill> {
    return this.transaction(actor, async tx => {
      await ensureDraftSpace(tx, actor)
      const inserted = await tx.run(`INSERT INTO ${this.tables.items} (${this.tables.id}, owner_user_id, name, summary, icon)
        VALUES ($1, $2, $3, $4, $5) ON CONFLICT (${this.tables.id}) DO NOTHING`,
      [input.id, actor.userId, input.name, input.summary, input.icon ?? null])
      if (!inserted) throw new ServiceError(`${this.kind.toUpperCase()}_ID_TAKEN`, 409)
      return ownedView(await this.records.itemRow(tx, actor, input.id), this.kind)
    })
  }

  update(actor: Actor, id: string, input: ManagedSkillUpdateInput): Promise<OwnedSkill> {
    return this.transaction(actor, async tx => {
      await this.records.itemRow(tx, actor, id, true)
      await tx.run(`UPDATE ${this.tables.items} SET name = $2, summary = $3, icon = $4 WHERE ${this.tables.id} = $1`,
        [id, input.name, input.summary, input.icon ?? null])
      return ownedView(await this.records.itemRow(tx, actor, id), this.kind)
    })
  }

  mine(actor: Actor): Promise<ManagedSkill[]> {
    return this.transaction(actor, async tx => {
      const rows = await tx.rows<SkillRow>(`SELECT s.*, s.${this.tables.id} AS skill_id, u.display_name AS author_name FROM ${this.tables.items} s
        JOIN users u ON u.user_id = s.owner_user_id
        WHERE s.owner_user_id = $1 AND s.archived_at IS NULL
        ORDER BY s.updated_at DESC, s.${this.tables.id}`, [actor.userId])
      return rows.map(skillView)
    })
  }

  owned(actor: Actor, id: string): Promise<OwnedSkill> {
    return this.transaction(actor, async tx => ownedView(await this.records.itemRow(tx, actor, id), this.kind))
  }

  remove(actor: Actor, id: string): Promise<void> {
    return this.transaction(actor, async tx => {
      await this.records.itemRow(tx, actor, id, true)
      if ((await this.records.marketListingStateRow(tx, id))?.enabled) throw new ServiceError(`${this.kind.toUpperCase()}_STILL_PUBLISHED`, 409)
      const userInstallations = this.kind === 'skill' ? "AND scope_type <> 'system'" : ''
      const [installation] = await tx.rows(`SELECT 1 FROM ${this.tables.installations}
        WHERE ${this.tables.id} = $1 ${userInstallations} LIMIT 1`, [id])
      if (installation) throw new ServiceError(`${this.kind.toUpperCase()}_STILL_INSTALLED`, 409)
      await tx.run(`UPDATE ${this.tables.items} SET archived_at = now() WHERE ${this.tables.id} = $1`, [id])
    })
  }

  versions(actor: Actor, id: string): Promise<PackageVersion[]> {
    return this.transaction(actor, async tx => {
      await this.records.itemRow(tx, actor, id)
      return (await tx.rows<InstallableVersionRow>(`SELECT * FROM ${this.tables.installableVersions} WHERE ${this.tables.id} = $1 ORDER BY version_number DESC`, [id]))
        .map(installableVersionView)
    })
  }

  version(actor: Actor, id: string, number: number): Promise<PackageVersion> {
    return this.transaction(actor, async tx => {
      await this.records.itemRow(tx, actor, id)
      return installableVersionView(await this.records.installableVersionRow(tx, id, number))
    })
  }

  private async latestInstallableVersion(tx: Transaction, id: string) {
    const [latest] = await tx.rows<InstallableVersionRow>(`SELECT * FROM ${this.tables.installableVersions}
      WHERE ${this.tables.id} = $1 ORDER BY version_number DESC LIMIT 1`, [id])
    return latest
  }

  private async confirmInstallableVersion(tx: Transaction, skill: SkillRow, input: VersionApproval) {
    const id = skill.skill_id
    const plugin = this.kind === 'plugin' ? requiredPackageMetadata(input) : undefined
    if (plugin) {
      const [existing] = await tx.rows<InstallableVersionRow>(`SELECT * FROM ${this.tables.installableVersions} WHERE ${this.tables.id} = $1
        AND package_version = $2`, [id, plugin.packageVersion])
      if (existing) {
        if (existing.package_digest === plugin.packageDigest && sameApproval(existing, skill, input)) return existing
        throw new ServiceError('PLUGIN_PACKAGE_VERSION_TAKEN', 409)
      }
    } else {
      const [existing] = await tx.rows<InstallableVersionRow>(`SELECT * FROM ${this.tables.installableVersions} WHERE ${this.tables.id} = $1
        AND draft_commit = $2 ORDER BY version_number DESC LIMIT 1`, [id, input.commit])
      if (existing) return existing
    }
    const previous = await this.latestInstallableVersion(tx, id)
    const version = (previous?.version_number ?? 0) + 1
    await tx.run(`INSERT INTO ${this.tables.installableVersions} (${this.tables.id}, version_number, draft_commit, name, summary, icon,
      scenario, trial_result, confirmed_by, confirmed_at${plugin ? ', package_version, package_digest' : ''})
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now()${plugin ? ', $10, $11' : ''})`,
    [id, version, input.commit, skill.name, skill.summary, skill.icon, input.scenario, input.result, skill.owner_user_id,
      ...(plugin ? [plugin.packageVersion, plugin.packageDigest] : [])])
    return this.records.installableVersionRow(tx, id, version)
  }

  createVersion(actor: Actor, id: string, input: VersionApproval): Promise<PackageVersion> {
    return this.transaction(actor, async tx => {
      const skill = await this.records.itemRow(tx, actor, id, true)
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
      await this.records.itemRow(tx, actor, id)
      const row = await this.records.marketListingStateRow(tx, id)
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

  publish(actor: Actor, id: string, input: Publish): Promise<PackagePublication>
  publish(actor: Actor, id: string, input: PackagePublishInput, mirror: MirrorVersion): Promise<PackagePublication>
  publish(actor: Actor, id: string, input: PackagePublishInput | Publish, mirror?: MirrorVersion): Promise<PackagePublication> {
    return this.transaction(actor, async tx => {
      if ((this.kind === 'skill') !== ('categoryId' in input)) throw new ServiceError('INVALID_INPUT', 400)
      // The same row serializes publishing, unlisting and installing across all server instances.
      const owned = await this.records.itemRow(tx, actor, id, true)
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
      let newCardSource: string | undefined
      if (!listingState) {
        // Serialize a first listing with changes to its official market source, when configured.
        const [source] = await tx.rows<{ source_code: string }>(
          "SELECT source_code FROM market_sources WHERE kind = $1 AND source_type = 'official' FOR SHARE", [this.kind])
        if (this.kind === 'skill' && !source) throw new ServiceError('MARKET_OFFICIAL_SOURCE_UNCONFIGURED', 409)
        newCardSource = source?.source_code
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
        await publishOfficialCard(tx, owned, version, category, input.requestId, publishedAt, newCardSource)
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

  unlist(actor: Actor, id: string): Promise<PackagePublication | null> {
    return this.transaction(actor, async tx => {
      await this.records.itemRow(tx, actor, id, true)
      const listingState = await this.records.marketListingStateRow(tx, id)
      if (!listingState) return null
      if (listingState.enabled) {
        if (this.kind === 'skill') {
          await tx.run(`UPDATE market_items SET status = 'unlisted'
            WHERE skill_id = $1 AND source_type = 'official'`, [id])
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
          OR strpos(lower(s.${this.tables.id}), lower($1)) > 0 OR strpos(lower(u.display_name), lower($1)) > 0)`
      const base = [query.q?.trim() || null]
      const rows = await tx.rows<MarketRow>(`SELECT r.*, r.${this.tables.id} AS skill_id, ${this.records.listingEnabled} AS enabled, v.name, v.summary, v.icon, u.display_name AS author_name${this.records.marketFields}
        ${this.records.marketFrom} WHERE ${predicate} AND ($2::text IS NULL OR ${this.records.categoryNameKey} = $2)
        AND ($3::timestamptz IS NULL OR (l.published_at, l.${this.tables.id}) < ($3::timestamptz, $4))
        ORDER BY l.published_at DESC, l.${this.tables.id} DESC LIMIT $5`,
      [...base, query.category ? categoryKey(query.category) : null, time, id, limit + 1])
      const categories = await tx.rows<{ category: string }>(`SELECT MIN(${this.records.categoryName}) AS category ${this.records.marketFrom}
        WHERE ${predicate} GROUP BY ${this.records.categoryNameKey} ORDER BY category`, base)
      const page = rows.slice(0, limit)
      const installs = new Map((await this.records.installedRows(tx, actor, page.map(row => row.skill_id), query.projectId))
        .map(row => [row.skill_id, installationView(row)]))
      const last = page.at(-1)
      return { items: page.map(row => ({ skill: skillView(row), publication: marketPublicationView(row),
        installation: installs.get(row.skill_id) ?? null })), categories: categories.map(row => row.category),
      nextCursor: rows.length > limit && last
        ? Buffer.from(JSON.stringify([last.published_at.toISOString(), last.skill_id])).toString('base64url') : null }
    }, query.projectId)
  }

  market(actor: Actor, id: string): Promise<PackageMarketItem> {
    return this.transaction(actor, async tx => {
      const [row] = await tx.rows<MarketRow>(`SELECT r.*, r.${this.tables.id} AS skill_id, ${this.records.listingEnabled} AS enabled, v.name, v.summary, v.icon, u.display_name AS author_name${this.records.marketFields}
        ${this.records.marketFrom} WHERE l.${this.tables.id} = $1 AND ${this.records.listingEnabled} AND s.archived_at IS NULL`,
      [id])
      if (!row) throw new ServiceError('NOT_FOUND', 404)
      const [installation] = await this.records.installedRows(tx, actor, [id])
      return { skill: skillView(row), publication: marketPublicationView(row), installation: installation ? installationView(installation) : null }
    })
  }

  installations(actor: Actor, projectId?: string): Promise<PackageInstallation[]> {
    return this.transaction(actor, async tx =>
      (await this.records.installedRows(tx, actor, null, projectId)).map(installationView), projectId)
  }

  projectInstallations(actor: Actor): Promise<ProjectSkillInstallation[]> {
    if (this.kind !== 'skill') throw new ServiceError('INVALID_INPUT', 400)
    return this.transaction(actor, async tx => {
      const rows = await this.records.projectInstallationRows(tx, actor)
      return rows.map(row => ({ ...installationView(row), projectId: String(row.project_id), projectName: row.project_name }))
    })
  }

  installation(actor: Actor, id: string, projectId?: string): Promise<PackageInstallation | null> {
    return this.transaction(actor, async tx => {
      const [row] = await this.records.installedRows(tx, actor, [id], projectId)
      return row ? installationView(row) : null
    }, projectId)
  }

  projectInstallationSource(actor: Actor, id: string, projectId: string) {
    return this.transaction(actor, async tx => {
      const [row] = await this.records.installedRows(tx, actor, [id], projectId)
      if (!row) throw new ServiceError('NOT_FOUND', 404)
      const item = ownedView(await this.records.itemRow(tx, actor, id, false, false), this.kind)
      const location = row.source === 'mine'
        ? { branch: item.draftBranch, path: item.draftPath, legacyPath: item.legacyDraftPath }
        : { branch: marketBranch, path: item.marketPath }
      return { ...location, version: row.version_number, commit: row.source_commit }
    }, projectId)
  }

  async install(actor: Actor, id: string, input: ManagedSkillInstallInput, checkDraft?: CheckDraft, projectId?: string): Promise<PackageInstallation> {
    const sync = this.installedSync
    const outcome = await this.transaction(actor, async tx => {
      const ownerUserId = sync && projectId ? await requireProjectSkillStorageOwner(tx, actor, projectId) : actor.userId
      const owned = await this.records.itemRow(tx, actor, id, true, input.source === 'mine')
      const listingState = input.source === 'market' ? await this.records.marketListingStateRow(tx, id) : undefined
      if (input.source === 'market' && !listingState?.enabled) throw new ServiceError('NOT_FOUND', 404)
      if (listingState && 'version' in input && listingState.version_number !== input.version) throw new ServiceError(`${this.kind.toUpperCase()}_VERSION_CHANGED`, 409)
      const version = await this.resolveInstallableVersion(tx, owned, input, checkDraft)
      const commit = listingState?.market_commit ?? version.draft_commit
      if (sync) {
        const location = { ownerUserId, projectId, skillKey: id }
        const skill = ownedView(owned, this.kind)
        const pin = { source: input.source, version: version.version_number, commit, requestId: listingState?.request_id ?? null,
          ...(input.source === 'mine' ? { draftPath: skill.draftPath, legacyDraftPath: skill.legacyDraftPath } : {}) }
        return { operationId: await sync.planInstall(tx, location, pin), version: pin.version }
      }
      const target = this.records.installationTarget(actor, projectId)
      const [existing] = await this.records.installedRows(tx, actor, [id], projectId)
      if (this.kind === 'skill' && !version.first_installed_at) {
        await tx.run(`UPDATE ${this.tables.installableVersions} SET first_installed_at = now()
          WHERE skill_id = $1 AND version_number = $2`, [id, version.version_number])
      }
      if (existing?.version_number === version.version_number) return installationView(existing)
      const keys = [target.value, id, version.version_number, input.source, commit, listingState?.request_id ?? null]
      const scoped = this.kind === 'skill'
      const now = scoped && tx.engine === 'postgres' ? "(now() AT TIME ZONE 'UTC')" : 'now()'
      if (existing) {
        await tx.run(`UPDATE ${this.tables.installations} SET version_number = $3, source = $4, source_commit = $5,
          release_request_id = $6, installed_at = ${now} WHERE ${target.column} = ${target.parameter} AND ${this.tables.id} = $2`, keys)
      } else {
        await tx.run(`INSERT INTO ${this.tables.installations} (${target.column}, ${this.tables.id}, version_number,
          source, source_commit, release_request_id, installed_at${scoped ? ', scope_type' : ''})
          VALUES (${target.parameter}, $2, $3, $4, $5, $6, ${now}${scoped ? ', $7' : ''})`, scoped ? [...keys, target.scope] : keys)
      }
      const [installed] = await this.records.installedRows(tx, actor, [id], projectId)
      if (!installed) throw new Error('Managed package installation could not be read after writing')
      return installationView(installed)
    }, projectId, !!sync)
    if (!('operationId' in outcome)) return outcome
    await sync!.run(outcome.operationId)
    const installed = await this.installation(actor, id, projectId)
    if (!installed || installed.version !== outcome.version) throw new ServiceError('SKILL_VERSION_CHANGED', 409)
    return installed
  }

  async uninstall(actor: Actor, id: string, projectId?: string): Promise<void> {
    const sync = this.installedSync
    const operationId = await this.transaction(actor, async tx => {
      if (sync) {
        const ownerUserId = projectId ? await requireProjectSkillStorageOwner(tx, actor, projectId) : actor.userId
        return sync.planRemove(tx, { ownerUserId, projectId, skillKey: id })
      }
      const target = this.records.installationTarget(actor, projectId)
      const [existing] = await this.records.installedRows(tx, actor, [id], projectId)
      if (!existing) return
      await this.records.itemRow(tx, actor, id, true, false)
      await tx.run(`DELETE FROM ${this.tables.installations} WHERE ${target.column} = ${target.parameter} AND ${this.tables.id} = $2`,
        [target.value, id])
    }, projectId, !!sync)
    if (operationId) await sync!.run(operationId)
  }
}

export class ManagedSkillRepository extends ManagedPackageRepository {
  constructor(database: Database, installedSync?: SkillInstallSync) {
    super(database, 'skill', installedSync)
  }
}
