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
  categoryKey, cursorKey, installedRows, installationView, listingRow, marketFrom, ownedView,
  publicationView, releaseRow, skillRow, skillView, versionRow, versionView,
  type MarketRow, type OwnedSkill, type SkillRow, type VersionRow,
} from './records.js'
import { ensureDraftSpace, migrateDraftSpaces, type MoveDraftSpace } from './draft-spaces.js'

export { managedSkillMarketPath } from './draft-spaces.js'
export type { OwnedSkill } from './records.js'

export type ManagedSkillMarketQuery = { q?: string; category?: string; cursor?: string; limit: number }
type Publish = ManagedSkillPublishInput & { commit: string }
type MirrorVersion = (owned: OwnedSkill, version: ManagedSkillVersion) => Promise<string>

export class ManagedSkillRepository {
  constructor(private readonly database: Database, private readonly draftBranches = 8) {
    if (!Number.isSafeInteger(draftBranches) || draftBranches < 1 || draftBranches > 4096) {
      throw new RangeError('Invalid managed skill draft branch count')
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
      const inserted = await tx.run(`INSERT INTO managed_skills (workspace_id, skill_id, owner_user_id, name, summary, icon)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (skill_id) DO NOTHING`,
      [actor.workspaceId, input.id, actor.userId, input.name, input.summary, input.icon ?? null])
      if (!inserted) throw new ServiceError('SKILL_ID_TAKEN', 409)
      return ownedView(await skillRow(tx, actor, input.id))
    })
  }

  update(actor: Actor, id: string, input: ManagedSkillUpdateInput): Promise<OwnedSkill> {
    return this.transaction(actor, async tx => {
      await skillRow(tx, actor, id, true)
      await tx.run('UPDATE managed_skills SET name = $2, summary = $3, icon = $4 WHERE skill_id = $1',
        [id, input.name, input.summary, input.icon ?? null])
      return ownedView(await skillRow(tx, actor, id))
    })
  }

  mine(actor: Actor): Promise<ManagedSkill[]> {
    return this.transaction(actor, async tx => {
      const rows = await tx.rows<SkillRow>(`SELECT s.*, u.display_name AS author_name FROM managed_skills s
        JOIN users u ON u.user_id = s.owner_user_id
        WHERE s.workspace_id = $1 AND s.owner_user_id = $2 AND s.archived_at IS NULL
        ORDER BY s.updated_at DESC, s.skill_id`, [actor.workspaceId, actor.userId])
      return rows.map(skillView)
    })
  }

  owned(actor: Actor, id: string): Promise<OwnedSkill> {
    return this.transaction(actor, async tx => ownedView(await skillRow(tx, actor, id)))
  }

  remove(actor: Actor, id: string): Promise<void> {
    return this.transaction(actor, async tx => {
      await skillRow(tx, actor, id, true)
      if ((await listingRow(tx, id))?.enabled) throw new ServiceError('SKILL_STILL_PUBLISHED', 409)
      const [installation] = await tx.rows('SELECT 1 FROM managed_skill_installations WHERE skill_id = $1 LIMIT 1', [id])
      if (installation) throw new ServiceError('SKILL_STILL_INSTALLED', 409)
      await tx.run('UPDATE managed_skills SET archived_at = now() WHERE skill_id = $1', [id])
    })
  }

  versions(actor: Actor, id: string): Promise<ManagedSkillVersion[]> {
    return this.transaction(actor, async tx => {
      await skillRow(tx, actor, id)
      return (await tx.rows<VersionRow>('SELECT * FROM managed_skill_versions WHERE skill_id = $1 ORDER BY version_number DESC', [id]))
        .map(versionView)
    })
  }

  version(actor: Actor, id: string, number: number): Promise<ManagedSkillVersion> {
    return this.transaction(actor, async tx => {
      await skillRow(tx, actor, id)
      return versionView(await versionRow(tx, id, number))
    })
  }

  createVersion(actor: Actor, id: string, input: ManagedSkillApprovalInput): Promise<ManagedSkillVersion> {
    return this.transaction(actor, async tx => {
      const skill = await skillRow(tx, actor, id, true)
      const [previous] = await tx.rows<VersionRow>(`SELECT * FROM managed_skill_versions WHERE skill_id = $1
        ORDER BY version_number DESC LIMIT 1`, [id])
      if (previous?.draft_commit === input.commit && previous.name === skill.name && previous.summary === skill.summary
        && previous.icon === skill.icon && previous.scenario === input.scenario && previous.trial_result === input.result) {
        return versionView(previous)
      }
      const version = (previous?.version_number ?? 0) + 1
      await tx.run(`INSERT INTO managed_skill_versions (skill_id, version_number, draft_commit, name, summary, icon,
        scenario, trial_result, confirmed_by, confirmed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())`,
      [id, version, input.commit, skill.name, skill.summary, skill.icon, input.scenario, input.result, actor.userId])
      return versionView(await versionRow(tx, id, version))
    })
  }

  publication(actor: Actor, id: string): Promise<ManagedSkillPublication | null> {
    return this.transaction(actor, async tx => {
      await skillRow(tx, actor, id)
      const row = await listingRow(tx, id)
      return row ? publicationView(row) : null
    })
  }

  publish(actor: Actor, id: string, input: Publish): Promise<ManagedSkillPublication>
  publish(actor: Actor, id: string, input: ManagedSkillPublishInput, mirror: MirrorVersion): Promise<ManagedSkillPublication>
  publish(actor: Actor, id: string, input: ManagedSkillPublishInput | Publish, mirror?: MirrorVersion): Promise<ManagedSkillPublication> {
    return this.transaction(actor, async tx => {
      // The same row serializes publishing, unlisting and installing across all server instances.
      const owned = await skillRow(tx, actor, id, true)
      const previous = await releaseRow(tx, id, input.requestId)
      if (previous) {
        if (previous.version_number !== input.version || previous.category !== input.category
          || ('commit' in input && previous.market_commit !== input.commit)) {
          throw new ServiceError('IDEMPOTENCY_CONFLICT', 409)
        }
        const current = await listingRow(tx, id)
        return publicationView({ ...previous, enabled: current?.request_id === input.requestId && current.enabled })
      }
      const version = versionView(await versionRow(tx, id, input.version))
      const key = categoryKey(input.category)
      const commit = 'commit' in input ? input.commit : await mirror!(ownedView(owned), version)
      const publishedAt = new Date()
      await tx.run(`INSERT INTO managed_skill_releases (skill_id, request_id, version_number, market_commit, category,
        category_key, published_at) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)`,
      [id, input.requestId, input.version, commit, input.category, key, publishedAt])
      if (await listingRow(tx, id)) {
        await tx.run(`UPDATE managed_skill_listings SET request_id = $2, enabled = true, published_at = $3::timestamptz
          WHERE skill_id = $1`, [id, input.requestId, publishedAt])
      } else {
        await tx.run(`INSERT INTO managed_skill_listings (workspace_id, skill_id, request_id, enabled, published_at)
          VALUES ($1, $2, $3, true, $4::timestamptz)`, [actor.workspaceId, id, input.requestId, publishedAt])
      }
      return { version: input.version, commit, category: input.category, status: 'published',
        publishedAt: publishedAt.toISOString() }
    })
  }

  unlist(actor: Actor, id: string): Promise<ManagedSkillPublication | null> {
    return this.transaction(actor, async tx => {
      await skillRow(tx, actor, id, true)
      const current = await listingRow(tx, id)
      if (!current) return null
      if (current.enabled) await tx.run('UPDATE managed_skill_listings SET enabled = false WHERE skill_id = $1', [id])
      return publicationView({ ...current, enabled: false })
    })
  }

  catalog(actor: Actor, query: ManagedSkillMarketQuery): Promise<ManagedSkillCatalog> {
    const [time, id] = cursorKey(query.cursor)
    const requested = Number.isSafeInteger(query.limit) ? Math.max(query.limit, 1) : 20
    const limit = Math.min(requested, 100)
    return this.transaction(actor, async tx => {
      const predicate = `l.workspace_id = $1 AND l.enabled AND s.archived_at IS NULL
        AND ($2::text IS NULL OR strpos(lower(v.name), lower($2)) > 0 OR strpos(lower(v.summary), lower($2)) > 0
          OR strpos(lower(s.skill_id), lower($2)) > 0 OR strpos(lower(u.display_name), lower($2)) > 0)`
      const base = [actor.workspaceId, query.q?.trim() || null]
      const rows = await tx.rows<MarketRow>(`SELECT r.*, l.enabled, v.name, v.summary, v.icon, u.display_name AS author_name
        ${marketFrom} WHERE ${predicate} AND ($3::text IS NULL OR r.category_key = $3)
        AND ($4::timestamptz IS NULL OR (l.published_at, l.skill_id) < ($4::timestamptz, $5))
        ORDER BY l.published_at DESC, l.skill_id DESC LIMIT $6`,
      [...base, query.category ? categoryKey(query.category) : null, time, id, limit + 1])
      const categories = await tx.rows<{ category: string }>(`SELECT MIN(r.category) AS category ${marketFrom}
        WHERE ${predicate} GROUP BY r.category_key ORDER BY category`, base)
      const page = rows.slice(0, limit)
      const installs = new Map((await installedRows(tx, actor, page.map(row => row.skill_id)))
        .map(row => [row.skill_id, installationView(row)]))
      const last = page.at(-1)
      return { items: page.map(row => ({ skill: skillView(row), publication: publicationView(row),
        installation: installs.get(row.skill_id) ?? null })), categories: categories.map(row => row.category),
      nextCursor: rows.length > limit && last
        ? Buffer.from(JSON.stringify([last.published_at.toISOString(), last.skill_id])).toString('base64url') : null }
    })
  }

  market(actor: Actor, id: string): Promise<ManagedSkillMarketItem> {
    return this.transaction(actor, async tx => {
      const [row] = await tx.rows<MarketRow>(`SELECT r.*, l.enabled, v.name, v.summary, v.icon, u.display_name AS author_name
        ${marketFrom} WHERE l.workspace_id = $1 AND l.skill_id = $2 AND l.enabled AND s.archived_at IS NULL`,
      [actor.workspaceId, id])
      if (!row) throw new ServiceError('NOT_FOUND', 404)
      const [installation] = await installedRows(tx, actor, [id])
      return { skill: skillView(row), publication: publicationView(row), installation: installation ? installationView(installation) : null }
    })
  }

  installations(actor: Actor): Promise<ManagedSkillInstallation[]> {
    return this.transaction(actor, async tx => (await installedRows(tx, actor)).map(installationView))
  }

  installation(actor: Actor, id: string): Promise<ManagedSkillInstallation | null> {
    return this.transaction(actor, async tx => {
      const [row] = await installedRows(tx, actor, [id])
      return row ? installationView(row) : null
    })
  }

  install(actor: Actor, id: string, input: ManagedSkillInstallInput): Promise<ManagedSkillInstallation> {
    return this.transaction(actor, async tx => {
      await skillRow(tx, actor, id, true, input.source === 'mine')
      const listing = input.source === 'market' ? await listingRow(tx, id) : undefined
      if (input.source === 'market' && !listing?.enabled) throw new ServiceError('NOT_FOUND', 404)
      if (listing && listing.version_number !== input.version) throw new ServiceError('SKILL_VERSION_CHANGED', 409)
      const version = await versionRow(tx, id, input.version)
      const commit = listing?.market_commit ?? version.draft_commit
      const [existing] = await installedRows(tx, actor, [id])
      if (existing?.version_number === input.version) return installationView(existing)
      const keys = [actor.workspaceId, actor.userId, id, input.version, input.source, commit, listing?.request_id ?? null]
      if (existing) {
        await tx.run(`UPDATE managed_skill_installations SET version_number = $4, source = $5, source_commit = $6,
          release_request_id = $7, installed_at = now() WHERE workspace_id = $1 AND user_id = $2 AND skill_id = $3`, keys)
      } else {
        await tx.run(`INSERT INTO managed_skill_installations (workspace_id, user_id, skill_id, version_number,
          source, source_commit, release_request_id, installed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now())`, keys)
      }
      const [installed] = await installedRows(tx, actor, [id])
      if (!installed) throw new Error('Managed skill installation could not be read after writing')
      return installationView(installed)
    })
  }

  uninstall(actor: Actor, id: string): Promise<void> {
    return this.transaction(actor, async tx => {
      const [existing] = await installedRows(tx, actor, [id])
      if (!existing) return
      await skillRow(tx, actor, id, true, false)
      await tx.run('DELETE FROM managed_skill_installations WHERE workspace_id = $1 AND user_id = $2 AND skill_id = $3',
        [actor.workspaceId, actor.userId, id])
    })
  }
}
