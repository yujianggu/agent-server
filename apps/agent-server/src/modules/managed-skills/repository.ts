import type {
  ManagedSkill, ManagedSkillApprovalInput, ManagedSkillCatalog, ManagedSkillCreateInput, ManagedSkillInstallInput,
  ManagedSkillInstallation, ManagedSkillMarketItem, ManagedSkillPublication, ManagedSkillPublishInput, ManagedSkillUpdateInput,
  ManagedSkillVersion,
} from '@agent-server/protocol'
import { checkAccess } from '../../adapters/persistence/model.js'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { ServiceError } from '../../service-error.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import {
  categoryKey, cursorKey, installationView, ownedView, packageRecords, packageTables, publicationView, skillView, versionView,
  type MarketRow, type OwnedSkill, type PackageKind, type PackageMetadata, type SkillRow, type VersionRow,
} from './records.js'
import { ensureDraftSpace, migrateDraftSpaces, type MoveDraftSpace } from './draft-spaces.js'

export { managedSkillMarketPath } from './draft-spaces.js'
export type { OwnedSkill } from './records.js'

export type ManagedSkillMarketQuery = { q?: string; category?: string; cursor?: string; limit: number }
type Publish = Extract<ManagedSkillPublishInput, { version: number }> & { commit: string }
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

function sameApproval(version: VersionRow, item: SkillRow, input: VersionApproval): boolean {
  return version.draft_commit === input.commit && version.name === item.name && version.summary === item.summary
    && version.icon === item.icon && version.scenario === input.scenario && version.trial_result === input.result
}

function requiredPackageMetadata({ packageVersion, packageDigest }: VersionApproval): PackageMetadata {
  if (!packageVersion || packageVersion.length > 64 || !packageDigest || !/^[0-9a-f]{64}$/.test(packageDigest)) {
    throw new ServiceError('PLUGIN_SOURCE_INVALID', 422)
  }
  return { packageVersion, packageDigest }
}

export class ManagedPackageRepository {
  private readonly records
  private readonly tables

  constructor(private readonly database: Database, private readonly kind: PackageKind, private readonly draftBranches = 8) {
    this.records = packageRecords(this.kind)
    this.tables = packageTables[this.kind]
    if (!Number.isSafeInteger(draftBranches) || draftBranches < 1 || draftBranches > 4096) {
      throw new RangeError('Invalid managed package draft branch count')
    }
  }

  private transaction<T>(actor: Actor, operation: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      return operation(tx)
    })
  }

  migrateDraftSpaces(move: MoveDraftSpace, actor?: Actor) {
    return migrateDraftSpaces(this.database, move, actor)
  }

  create(actor: Actor, input: ManagedSkillCreateInput): Promise<OwnedSkill> {
    return this.transaction(actor, async tx => {
      await ensureDraftSpace(tx, actor, this.draftBranches)
      const inserted = await tx.run(`INSERT INTO ${this.tables.items} (workspace_id, ${this.tables.id}, owner_user_id, name, summary, icon)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (${this.tables.id}) DO NOTHING`,
      [actor.workspaceId, input.id, actor.userId, input.name, input.summary, input.icon ?? null])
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
        WHERE s.workspace_id = $1 AND s.owner_user_id = $2 AND s.archived_at IS NULL
        ORDER BY s.updated_at DESC, s.${this.tables.id}`, [actor.workspaceId, actor.userId])
      return rows.map(skillView)
    })
  }

  owned(actor: Actor, id: string): Promise<OwnedSkill> {
    return this.transaction(actor, async tx => ownedView(await this.records.itemRow(tx, actor, id), this.kind))
  }

  remove(actor: Actor, id: string): Promise<void> {
    return this.transaction(actor, async tx => {
      await this.records.itemRow(tx, actor, id, true)
      if ((await this.records.listingRow(tx, id))?.enabled) throw new ServiceError(`${this.kind.toUpperCase()}_STILL_PUBLISHED`, 409)
      const [installation] = await tx.rows(`SELECT 1 FROM ${this.tables.installations} WHERE ${this.tables.id} = $1 LIMIT 1`, [id])
      if (installation) throw new ServiceError(`${this.kind.toUpperCase()}_STILL_INSTALLED`, 409)
      await tx.run(`UPDATE ${this.tables.items} SET archived_at = now() WHERE ${this.tables.id} = $1`, [id])
    })
  }

  versions(actor: Actor, id: string): Promise<PackageVersion[]> {
    return this.transaction(actor, async tx => {
      await this.records.itemRow(tx, actor, id)
      return (await tx.rows<VersionRow>(`SELECT * FROM ${this.tables.versions} WHERE ${this.tables.id} = $1 ORDER BY version_number DESC`, [id]))
        .map(versionView)
    })
  }

  version(actor: Actor, id: string, number: number): Promise<PackageVersion> {
    return this.transaction(actor, async tx => {
      await this.records.itemRow(tx, actor, id)
      return versionView(await this.records.versionRow(tx, id, number))
    })
  }

  private async confirmVersion(tx: Transaction, skill: SkillRow, input: VersionApproval) {
    const id = skill.skill_id
    const plugin = this.kind === 'plugin' ? requiredPackageMetadata(input) : undefined
    if (plugin) {
      const [existing] = await tx.rows<VersionRow>(`SELECT * FROM ${this.tables.versions} WHERE ${this.tables.id} = $1
        AND package_version = $2`, [id, plugin.packageVersion])
      if (existing) {
        if (existing.package_digest === plugin.packageDigest && sameApproval(existing, skill, input)) return existing
        throw new ServiceError('PLUGIN_PACKAGE_VERSION_TAKEN', 409)
      }
    } else {
      const [existing] = await tx.rows<VersionRow>(`SELECT * FROM ${this.tables.versions} WHERE ${this.tables.id} = $1
        AND draft_commit = $2 ORDER BY version_number DESC LIMIT 1`, [id, input.commit])
      if (existing) return existing
    }
    const [previous] = await tx.rows<{ version_number: number }>(`SELECT version_number FROM ${this.tables.versions}
      WHERE ${this.tables.id} = $1 ORDER BY version_number DESC LIMIT 1`, [id])
    const version = (previous?.version_number ?? 0) + 1
    await tx.run(`INSERT INTO ${this.tables.versions} (${this.tables.id}, version_number, draft_commit, name, summary, icon,
      scenario, trial_result, confirmed_by, confirmed_at${plugin ? ', package_version, package_digest' : ''})
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now()${plugin ? ', $10, $11' : ''})`,
    [id, version, input.commit, skill.name, skill.summary, skill.icon, input.scenario, input.result, skill.owner_user_id,
      ...(plugin ? [plugin.packageVersion, plugin.packageDigest] : [])])
    return this.records.versionRow(tx, id, version)
  }

  createVersion(actor: Actor, id: string, input: VersionApproval): Promise<PackageVersion> {
    return this.transaction(actor, async tx => {
      const skill = await this.records.itemRow(tx, actor, id, true)
      return versionView(await this.confirmVersion(tx, skill, input))
    })
  }

  private async resolveVersion(tx: Transaction, owned: SkillRow,
    input: { version: number } | { approval: ManagedSkillApprovalInput }, checkDraft?: CheckDraft) {
    if ('version' in input) return this.records.versionRow(tx, owned.skill_id, input.version)
    if (this.kind !== 'skill' || !checkDraft) throw new ServiceError('INVALID_INPUT', 400)
    await checkDraft(ownedView(owned, this.kind), input.approval.commit)
    return this.confirmVersion(tx, owned, input.approval)
  }

  publication(actor: Actor, id: string): Promise<PackagePublication | null> {
    return this.transaction(actor, async tx => {
      await this.records.itemRow(tx, actor, id)
      const row = await this.records.listingRow(tx, id)
      return row ? publicationView(row) : null
    })
  }

  publish(actor: Actor, id: string, input: Publish): Promise<PackagePublication>
  publish(actor: Actor, id: string, input: ManagedSkillPublishInput, mirror: MirrorVersion, checkDraft?: CheckDraft): Promise<PackagePublication>
  publish(actor: Actor, id: string, input: ManagedSkillPublishInput | Publish, mirror?: MirrorVersion, checkDraft?: CheckDraft): Promise<PackagePublication> {
    return this.transaction(actor, async tx => {
      // The same row serializes publishing, unlisting and installing across all server instances.
      const owned = await this.records.itemRow(tx, actor, id, true)
      const previous = await this.records.releaseRow(tx, id, input.requestId)
      const current = await this.records.listingRow(tx, id)
      if (previous) {
        const matchesVersion = 'version' in input ? previous.version_number === input.version
          : (await this.records.versionRow(tx, id, previous.version_number)).draft_commit === input.approval.commit
        if (!matchesVersion || previous.category !== input.category
          || ('commit' in input && previous.market_commit !== input.commit)) {
          throw new ServiceError('IDEMPOTENCY_CONFLICT', 409)
        }
        const sameRelease = this.kind === 'skill' && current && current.version_number === previous.version_number
          && current.market_commit === previous.market_commit && current.category === previous.category
          && current.published_at.getTime() === previous.published_at.getTime()
        return publicationView({ ...previous, enabled: !!(current?.enabled && (current.request_id === input.requestId || sameRelease)) })
      }
      const version = await this.resolveVersion(tx, owned, input, checkDraft)
      if (this.kind === 'skill' && current?.enabled && version.version_number < current.version_number) {
        throw new ServiceError('SKILL_MARKET_VERSION_CHANGED', 409)
      }
      const key = categoryKey(input.category)
      const reusable = this.kind === 'skill' && current?.enabled && current.version_number === version.version_number
        && current.category === input.category && (!('commit' in input) || current.market_commit === input.commit) ? current : undefined
      const commit = reusable?.market_commit ?? ('commit' in input ? input.commit : await mirror!(ownedView(owned, this.kind), versionView(version)))
      const publishedAt = reusable?.published_at ?? new Date(Math.max(Date.now(), (current?.published_at.getTime() ?? 0) + 1))
      await tx.run(`INSERT INTO ${this.tables.releases} (${this.tables.id}, request_id, version_number, market_commit, category,
        category_key, published_at) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)`,
      [id, input.requestId, version.version_number, commit, input.category, key, publishedAt])
      // A second request ID remembers its result without moving the listing or writing to Git again.
      if (reusable) return publicationView(reusable)
      if (current) {
        await tx.run(`UPDATE ${this.tables.listings} SET request_id = $2, enabled = true, published_at = $3::timestamptz
          WHERE ${this.tables.id} = $1`, [id, input.requestId, publishedAt])
      } else {
        await tx.run(`INSERT INTO ${this.tables.listings} (workspace_id, ${this.tables.id}, request_id, enabled, published_at)
          VALUES ($1, $2, $3, true, $4::timestamptz)`, [actor.workspaceId, id, input.requestId, publishedAt])
      }
      return publicationView({ ...version, request_id: input.requestId, market_commit: commit, category: input.category,
        enabled: true, published_at: publishedAt })
    })
  }

  unlist(actor: Actor, id: string): Promise<PackagePublication | null> {
    return this.transaction(actor, async tx => {
      await this.records.itemRow(tx, actor, id, true)
      const current = await this.records.listingRow(tx, id)
      if (!current) return null
      if (current.enabled) await tx.run(`UPDATE ${this.tables.listings} SET enabled = false WHERE ${this.tables.id} = $1`, [id])
      return publicationView({ ...current, enabled: false })
    })
  }

  catalog(actor: Actor, query: ManagedSkillMarketQuery): Promise<PackageCatalog> {
    const [time, id] = cursorKey(query.cursor)
    const requested = Number.isSafeInteger(query.limit) ? Math.max(query.limit, 1) : 20
    const limit = Math.min(requested, 100)
    return this.transaction(actor, async tx => {
      const predicate = `l.workspace_id = $1 AND l.enabled AND s.archived_at IS NULL
        AND ($2::text IS NULL OR strpos(lower(v.name), lower($2)) > 0 OR strpos(lower(v.summary), lower($2)) > 0
          OR strpos(lower(s.${this.tables.id}), lower($2)) > 0 OR strpos(lower(u.display_name), lower($2)) > 0)`
      const base = [actor.workspaceId, query.q?.trim() || null]
      const rows = await tx.rows<MarketRow>(`SELECT r.*, r.${this.tables.id} AS skill_id, l.enabled, v.name, v.summary, v.icon, u.display_name AS author_name${this.records.packageSelect}
        ${this.records.marketFrom} WHERE ${predicate} AND ($3::text IS NULL OR r.category_key = $3)
        AND ($4::timestamptz IS NULL OR (l.published_at, l.${this.tables.id}) < ($4::timestamptz, $5))
        ORDER BY l.published_at DESC, l.${this.tables.id} DESC LIMIT $6`,
      [...base, query.category ? categoryKey(query.category) : null, time, id, limit + 1])
      const categories = await tx.rows<{ category: string }>(`SELECT MIN(r.category) AS category ${this.records.marketFrom}
        WHERE ${predicate} GROUP BY r.category_key ORDER BY category`, base)
      const page = rows.slice(0, limit)
      const installs = new Map((await this.records.installedRows(tx, actor, page.map(row => row.skill_id)))
        .map(row => [row.skill_id, installationView(row)]))
      const last = page.at(-1)
      return { items: page.map(row => ({ skill: skillView(row), publication: publicationView(row),
        installation: installs.get(row.skill_id) ?? null })), categories: categories.map(row => row.category),
      nextCursor: rows.length > limit && last
        ? Buffer.from(JSON.stringify([last.published_at.toISOString(), last.skill_id])).toString('base64url') : null }
    })
  }

  market(actor: Actor, id: string): Promise<PackageMarketItem> {
    return this.transaction(actor, async tx => {
      const [row] = await tx.rows<MarketRow>(`SELECT r.*, r.${this.tables.id} AS skill_id, l.enabled, v.name, v.summary, v.icon, u.display_name AS author_name${this.records.packageSelect}
        ${this.records.marketFrom} WHERE l.workspace_id = $1 AND l.${this.tables.id} = $2 AND l.enabled AND s.archived_at IS NULL`,
      [actor.workspaceId, id])
      if (!row) throw new ServiceError('NOT_FOUND', 404)
      const [installation] = await this.records.installedRows(tx, actor, [id])
      return { skill: skillView(row), publication: publicationView(row), installation: installation ? installationView(installation) : null }
    })
  }

  installations(actor: Actor): Promise<PackageInstallation[]> {
    return this.transaction(actor, async tx => (await this.records.installedRows(tx, actor)).map(installationView))
  }

  installation(actor: Actor, id: string): Promise<PackageInstallation | null> {
    return this.transaction(actor, async tx => {
      const [row] = await this.records.installedRows(tx, actor, [id])
      return row ? installationView(row) : null
    })
  }

  install(actor: Actor, id: string, input: ManagedSkillInstallInput, checkDraft?: CheckDraft): Promise<PackageInstallation> {
    return this.transaction(actor, async tx => {
      const owned = await this.records.itemRow(tx, actor, id, true, input.source === 'mine')
      const listing = input.source === 'market' ? await this.records.listingRow(tx, id) : undefined
      if (input.source === 'market' && !listing?.enabled) throw new ServiceError('NOT_FOUND', 404)
      if (listing && 'version' in input && listing.version_number !== input.version) throw new ServiceError(`${this.kind.toUpperCase()}_VERSION_CHANGED`, 409)
      const version = await this.resolveVersion(tx, owned, input, checkDraft)
      const commit = listing?.market_commit ?? version.draft_commit
      const [existing] = await this.records.installedRows(tx, actor, [id])
      if (existing?.version_number === version.version_number) return installationView(existing)
      const keys = [actor.workspaceId, actor.userId, id, version.version_number, input.source, commit, listing?.request_id ?? null]
      if (existing) {
        await tx.run(`UPDATE ${this.tables.installations} SET version_number = $4, source = $5, source_commit = $6,
          release_request_id = $7, installed_at = now() WHERE workspace_id = $1 AND user_id = $2 AND ${this.tables.id} = $3`, keys)
      } else {
        await tx.run(`INSERT INTO ${this.tables.installations} (workspace_id, user_id, ${this.tables.id}, version_number,
          source, source_commit, release_request_id, installed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now())`, keys)
      }
      const [installed] = await this.records.installedRows(tx, actor, [id])
      if (!installed) throw new Error('Managed package installation could not be read after writing')
      return installationView(installed)
    })
  }

  uninstall(actor: Actor, id: string): Promise<void> {
    return this.transaction(actor, async tx => {
      const [existing] = await this.records.installedRows(tx, actor, [id])
      if (!existing) return
      await this.records.itemRow(tx, actor, id, true, false)
      await tx.run(`DELETE FROM ${this.tables.installations} WHERE workspace_id = $1 AND user_id = $2 AND ${this.tables.id} = $3`,
        [actor.workspaceId, actor.userId, id])
    })
  }
}

export class ManagedSkillRepository extends ManagedPackageRepository {
  constructor(database: Database, draftBranches?: number) {
    super(database, 'skill', draftBranches)
  }
}
