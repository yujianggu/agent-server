import type { SkillInstallSync } from '../../modules/managed-skills/install-sync.js'
import { lockInstallWorkspace } from './skill-install-git-operations.js'
import { createMarketItemSchema, marketItemIdSchema, marketItemReferenceSchema } from '@agent-server/protocol'
import type {
  CreateMarketItemInput, CreateMarketSourceInput, MarketItem, MarketItemPage, MarketItems, MarketKind, MarketSource, RepositoryMarketSource, UpdateMarketItemInput,
  UpdateMarketSourceInput, SkillMarketItem, SkillMarketItems,
} from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { installationView, marketPublicationView, packageRecords, skillView, type MarketRow } from '../../modules/managed-skills/records.js'
import { canonicalRepositoryUrl, marketBrowseUrl, repositorySkillDirectory } from '../../modules/marketplace/links.js'
import type { MarketplaceRepository, MarketQuery, RepositorySkillPackage, SkillCatalogQuery, SkillMarketPageQuery } from '../../modules/marketplace/marketplace-repository.js'
import type { Database, Transaction } from './database.js'
import { directoryNameKey } from './directory-names.js'
import { RepositorySkillInstallationQueries } from './repository-skill-installations.js'
import { checkAccess, StoreError } from './model.js'
import { insertWithIdentity } from './generated-identity.js'
import { repositorySkillKey, requireMarketItemId } from './market-item-identity.js'

type SourceFields = {
  source_code: string; kind: MarketKind; name: string; enabled: boolean; sort_order: number;
}
type RepoFields = { git_provider: RepositoryMarketSource['gitProvider']; repo_url: string; default_branch: string }
type RepositoryRow = SourceFields & RepoFields & { source_type: 'repository' }
type SourceRow = RepositoryRow | (SourceFields & { source_type: 'official'; git_provider: null; repo_url: null; default_branch: null })
type ItemRow = {
  id: number | string; source_code: string; kind: MarketItem['kind']; title: string; summary: string; icon_url: string | null;
  author_name: string | null; author_avatar_url: string | null; category: string | null; tags: string[]; repo_path: string;
  repo_path_type: MarketItem['repoPathType']; repo_ref_type: MarketItem['repoRefType']; repo_ref: string | null;
  status: MarketItem['status']; published_at: Date | null;
}
type ListedItem = ItemRow & RepoFields & { name: string }
type NumberedItemRow = (ListedItem | { id: null }) & { total: number | string; page_start: number | string }

const marketSourceMatch = `(i.workspace_id, i.source_code, i.kind) = (s.workspace_id, s.source_code, s.kind) AND i.source_type = 'repository' AND s.source_type = 'repository'`
const marketJoin = `FROM market_items i JOIN market_sources s ON ${marketSourceMatch}`
const marketItemPredicate = `i.workspace_id = $1 AND i.kind = $2 AND ($3::text IS NULL OR i.source_code = $3)
  AND ($4::boolean OR (i.status = 'published' AND s.enabled)) AND ($5::text IS NULL OR i.status = $5)`
const sourceFields = 'source_code, source_type, kind, name, git_provider, repo_url, default_branch, enabled, sort_order'
const listedFields = 'i.*, s.name, s.git_provider, s.repo_url, s.default_branch'

function marketTags(engine: Transaction['engine']) {
  return engine === 'mysql' ? `JSON_TABLE(i.tags, '$[*]' COLUMNS (value VARCHAR(80) PATH '$')) t`
    : engine === 'sqlite' ? 'json_each(i.tags) t' : 'unnest(i.tags) t(value)'
}

function marketItemSearch(engine: Transaction['engine']) {
  return `($6::text IS NULL OR i.category_key = $6)
    AND ($7::text IS NULL OR strpos(lower(i.title), lower($7)) > 0 OR strpos(lower(i.summary), lower($7)) > 0
      OR strpos(lower(i.author_name), lower($7)) > 0 OR EXISTS (SELECT 1 FROM ${marketTags(engine)} WHERE strpos(lower(t.value), lower($7)) > 0))`
}

// Repository rows supply their own metadata. For official rows the pinned release
// supplies the icon and the current directory records supply the author and classification.
const skillCatalogJoin = `FROM market_items i JOIN market_sources s
  ON (i.workspace_id, i.source_code, i.kind, i.source_type) = (s.workspace_id, s.source_code, s.kind, s.source_type)
  LEFT JOIN managed_skill_market_publications r ON (r.skill_id, r.request_id) = (i.skill_id, i.request_id)
  LEFT JOIN managed_skill_installable_versions v ON (v.skill_id, v.version_number) = (r.skill_id, r.version_number)
  LEFT JOIN managed_skills m ON (m.workspace_id, m.skill_id) = (i.workspace_id, i.skill_id)
  LEFT JOIN users u ON u.user_id = m.owner_user_id
  LEFT JOIN skill_market_categories c ON c.category_id = r.category_id`
const catalogCategory = 'COALESCE(c.name, i.category)'
const catalogCategoryKey = 'COALESCE(c.name_key, i.category_key)'
const skillCatalogPredicate = `i.workspace_id = $1 AND i.kind = 'skill' AND i.status = 'published' AND s.enabled
  AND (i.source_type = 'repository' OR (v.skill_id IS NOT NULL AND m.archived_at IS NULL AND c.category_id IS NOT NULL))
  AND ($2::text IS NULL OR i.source_code = $2)`
const managedRecords = packageRecords('skill')

type OfficialCatalogRow = Pick<MarketRow, 'skill_id' | 'icon' | 'request_id' | 'version_number' | 'market_commit' | 'category_id'> & {
  source_type: 'official'; id: number | string; title: string; summary: string; source_code: string; name: string;
  published_at: Date; release_published_at: Date; owner_name: string; category_name: string;
}
type CatalogRow = OfficialCatalogRow | (ListedItem & { source_type: 'repository'; published_at: Date })

function skillCatalogSearch(engine: Transaction['engine']) {
  return `($3::text IS NULL OR strpos(lower(i.title), lower($3)) > 0 OR strpos(lower(i.summary), lower($3)) > 0
    OR strpos(lower(COALESCE(u.display_name, i.author_name)), lower($3)) > 0 OR strpos(lower(i.skill_id), lower($3)) > 0
    OR EXISTS (SELECT 1 FROM ${marketTags(engine)} WHERE strpos(lower(t.value), lower($3)) > 0))`
}

async function skillCatalogCards(tx: Transaction, actor: Actor, rows: CatalogRow[]): Promise<SkillMarketItem[]> {
  const skillIds = rows.flatMap(row => row.source_type === 'official' ? [row.skill_id] : [])
  const installations = new Map((await managedRecords.installedRows(tx, actor, skillIds))
    .map(row => [row.skill_id, installationView(row)]))
  return rows.map(row => {
    if (row.source_type === 'repository') return { sourceType: 'repository', item: item(row, row) }
    return { sourceType: 'official', id: String(row.id), sourceCode: row.source_code, sourceName: row.name,
      item: {
        skill: skillView({ ...row, name: row.title, author_name: row.owner_name }),
        publication: marketPublicationView({ ...row, category: row.category_name, enabled: true, published_at: row.release_published_at }),
        installation: installations.get(row.skill_id) ?? null,
      } }
  })
}

function marketItemFilters(actor: Actor, query: MarketQuery, includeHidden: boolean) {
  const base = [actor.workspaceId, query.kind, query.sourceCode ?? null, includeHidden, query.status ?? null]
  const category = query.category ? comparableName(query.category) : null
  return { base, values: [...base, category, query.q ?? null] }
}

function source(row: RepositoryRow): RepositoryMarketSource
function source(row: SourceRow): MarketSource
function source(row: SourceRow): MarketSource {
  const fields = { sourceCode: row.source_code, kind: row.kind, name: row.name, enabled: row.enabled, sortOrder: row.sort_order }
  if (row.source_type === 'official') {
    return { ...fields, sourceType: 'official', gitProvider: null, repoUrl: null, defaultBranch: null }
  }
  return { ...fields, sourceType: 'repository', gitProvider: row.git_provider, repoUrl: row.repo_url, defaultBranch: row.default_branch }
}

function itemFields(row: ItemRow): CreateMarketItemInput {
  return {
    sourceCode: row.source_code, kind: row.kind, title: row.title, summary: row.summary, iconUrl: row.icon_url,
    authorName: row.author_name, authorAvatarUrl: row.author_avatar_url, category: row.category, tags: row.tags,
    repoPath: row.repo_path, repoPathType: row.repo_path_type, repoRefType: row.repo_ref_type, repoRef: row.repo_ref,
    status: row.status,
  }
}

function item(row: ItemRow, origin: RepoFields & { name: string }): MarketItem {
  const fields = itemFields(row)
  return { ...fields, id: String(row.id), sourceName: origin.name, publishedAt: row.published_at?.toISOString() ?? null,
    browseUrl: marketBrowseUrl({ repoUrl: origin.repo_url, gitProvider: origin.git_provider, defaultBranch: origin.default_branch }, fields) }
}

function comparableName(value: string): string {
  const normalized = directoryNameKey(value)
  if (Buffer.byteLength(normalized) > 256) throw new StoreError('INVALID_INPUT', 400)
  return normalized
}

function cursorKey(cursor?: string): { time: Date; reference: string } | undefined {
  if (cursor === undefined) return undefined
  try {
    const buffer = Buffer.from(cursor, 'base64url')
    const value: unknown = JSON.parse(buffer.toString('utf8'))
    if (buffer.toString('base64url') === cursor && Array.isArray(value) && value.length === 2
      && typeof value[0] === 'string' && new Date(value[0]).toISOString() === value[0]
      && typeof value[1] === 'string' && marketItemReferenceSchema.safeParse(value[1]).success) return { time: new Date(value[0]), reference: value[1] }
  } catch {
    // All malformed cursors use the same public error.
  }
  throw new StoreError('INVALID_CURSOR', 400)
}

function cursorPage(cursor: ReturnType<typeof cursorKey>, timeOrder: string, parameter: number) {
  // A page begun before the upgrade must keep its old UUID ordering for tied dates.
  const legacy = cursor && !marketItemIdSchema.safeParse(cursor.reference).success
  const identity = legacy ? 'legacy.legacy_id' : 'i.id'
  const referenceParameter = '$' + (parameter + 1)
  const reference = legacy ? referenceParameter : `CAST(${referenceParameter} AS BIGINT)`
  return {
    identity,
    join: legacy ? 'JOIN market_item_legacy_ids legacy ON (legacy.workspace_id, legacy.item_id) = (i.workspace_id, i.id)' : '',
    filter: cursor ? `AND (${timeOrder}, ${identity}) < ($${parameter}, ${reference})` : '',
    values: cursor ? [cursor.time, cursor.reference.toLowerCase()] : [],
  }
}

function encodeCursor(time: Date, id: number | string) {
  return Buffer.from(JSON.stringify([time.toISOString(), String(id)])).toString('base64url')
}

async function sourceRow(tx: Transaction, workspaceId: string, code: string, lock: 'read' | 'write'): Promise<SourceRow> {
  const [row] = await tx.rows<SourceRow>(`
    SELECT ${sourceFields} FROM market_sources WHERE (workspace_id, source_code) = ($1, $2)
    ${lock === 'write' ? 'FOR UPDATE' : 'FOR SHARE'}
  `, [workspaceId, code])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  return row
}

async function itemSource(tx: Transaction, workspaceId: string, input: CreateMarketItemInput): Promise<RepositoryRow> {
  const origin = await sourceRow(tx, workspaceId, input.sourceCode, 'read')
  if (origin.kind !== input.kind) throw new StoreError('MARKET_SOURCE_KIND_MISMATCH', 400)
  if (origin.source_type === 'official') throw new StoreError('MARKET_SOURCE_OFFICIAL', 409)
  return origin
}

async function publishedSkill(tx: Transaction, workspaceId: string, id: string): Promise<RepositorySkillPackage> {
  const [row] = await tx.rows<ItemRow>(`SELECT * FROM market_items
    WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT) AND kind = 'skill' AND source_type = 'repository' AND status = 'published' FOR UPDATE`, [workspaceId, id])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  const origin = await sourceRow(tx, workspaceId, row.source_code, 'read')
  if (origin.kind !== 'skill' || origin.source_type !== 'repository' || !origin.enabled) throw new StoreError('NOT_FOUND', 404)
  return { item: item(row, origin), source: source(origin) }
}

async function protectInstalledDirectory(tx: Transaction, workspaceId: string, previous: ItemRow, input: CreateMarketItemInput) {
  if (previous.kind !== 'skill') return
  const oldDirectory = repositorySkillDirectory({ repoPath: previous.repo_path, repoPathType: previous.repo_path_type })
  if (previous.source_code === input.sourceCode && oldDirectory === repositorySkillDirectory(input)) return
  // Install and refresh take the same market_items row lock before using or creating snapshots.
  const key = [workspaceId, String(previous.id)]
  const [used] = await tx.rows(`SELECT 1 FROM managed_skill_installations
    WHERE workspace_id = $1 AND repository_item_id = CAST($2 AS BIGINT) LIMIT 1`, key)
  const [pending] = await tx.rows(`SELECT 1 FROM skill_install_git_operations WHERE workspace_id = $1
    AND skill_key = $2 AND source = 'repository' AND kind = 'install' AND status = 'pending' LIMIT 1`,
    [workspaceId, await repositorySkillKey(tx, workspaceId, String(previous.id))])
  if (used || pending) throw new StoreError('MARKET_SKILL_DIRECTORY_INSTALLED', 409)
  await tx.run('DELETE FROM repository_skill_snapshots WHERE workspace_id = $1 AND item_id = CAST($2 AS BIGINT)', key)
}

function itemValues(input: CreateMarketItemInput) {
  return [input.sourceCode, input.title, input.summary, input.iconUrl, input.authorName, input.authorAvatarUrl,
    input.category, input.category === null ? null : comparableName(input.category), input.tags,
    input.repoPath, input.repoPathType, input.repoRefType, input.repoRef, input.status]
}

async function write<T>(code: string, operation: () => Promise<T>): Promise<T> {
  try { return await operation() }
  catch (failure) {
    if (failure instanceof Error && 'code' in failure && failure.code === '23505') throw new StoreError(code, 409)
    throw failure
  }
}

export class MarketQueries implements MarketplaceRepository {
  readonly skillInstallations: RepositorySkillInstallationQueries

  constructor(private readonly database: Database, installedSync?: SkillInstallSync) {
    this.skillInstallations = new RepositorySkillInstallationQueries(database, publishedSkill, installedSync)
  }

  sources(actor: Actor, kind: MarketKind, includeDisabled = false): Promise<MarketSource[]> {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const rows = await tx.rows<SourceRow>(`
        SELECT ${sourceFields} FROM market_sources WHERE workspace_id = $1 AND kind = $2 AND ($3::boolean OR enabled)
        ORDER BY sort_order, source_code
      `, [actor.workspaceId, kind, includeDisabled])
      return rows.map(source)
    })
  }

  items(actor: Actor, query: MarketQuery, includeHidden = false): Promise<MarketItems> {
    const cursor = cursorKey(query.cursor)
    const { base, values } = marketItemFilters(actor, query, includeHidden)
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const timeOrder = includeHidden ? 'COALESCE(i.published_at, i.created_at)' : 'i.published_at'
      const paging = cursorPage(cursor, timeOrder, values.length + 1)
      const pageArgs = [...values, ...paging.values]
      const rows = await tx.rows<ListedItem & { sort_time: Date; cursor_id: number | string }>(`
        SELECT ${listedFields}, ${timeOrder} AS sort_time, ${paging.identity} AS cursor_id ${marketJoin} ${paging.join}
        WHERE ${marketItemPredicate} AND ${marketItemSearch(tx.engine)}
        ${paging.filter} ORDER BY sort_time DESC, ${paging.identity} DESC LIMIT $${pageArgs.length + 1}
      `, [...pageArgs, query.limit + 1])
      const categories = await tx.rows<{ category: string }>(`
        SELECT MIN(i.category) AS category ${marketJoin}
        WHERE ${marketItemPredicate} AND i.category_key IS NOT NULL
        GROUP BY i.category_key ORDER BY category
      `, base)
      const page = rows.slice(0, query.limit)
      const last = page.at(-1)
      return { items: page.map(row => item(row, row)), categories: categories.map(row => row.category),
        nextCursor: rows.length > query.limit && last ? encodeCursor(last.sort_time, last.cursor_id) : null }
    })
  }

  skillCatalog(actor: Actor, query: SkillCatalogQuery): Promise<SkillMarketItems> {
    const cursor = cursorKey(query.cursor)
    const base = [actor.workspaceId, query.sourceCode ?? null, query.q ?? null]
    const category = query.category ? comparableName(query.category) : null
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const filter = `WHERE ${skillCatalogPredicate} AND ${skillCatalogSearch(tx.engine)}`
      const paging = cursorPage(cursor, 'i.published_at', 5)
      const pageArgs = [...base, category, ...paging.values]
      const rows = await tx.rows<CatalogRow & { cursor_id: number | string }>(`
        SELECT ${listedFields}, u.display_name AS owner_name, v.icon, c.name AS category_name,
          r.version_number, r.market_commit, r.category_id, r.published_at AS release_published_at,
          ${paging.identity} AS cursor_id
        ${skillCatalogJoin} ${paging.join} ${filter} AND ($4::text IS NULL OR ${catalogCategoryKey} = $4)
        ${paging.filter} ORDER BY i.published_at DESC, ${paging.identity} DESC LIMIT $${pageArgs.length + 1}
      `, [...pageArgs, query.limit + 1])
      const categories = await tx.rows<{ category: string }>(`SELECT MIN(${catalogCategory}) AS category
        ${skillCatalogJoin} ${filter} AND ${catalogCategoryKey} IS NOT NULL GROUP BY ${catalogCategoryKey} ORDER BY category`, base)
      const page = rows.slice(0, query.limit)
      const last = page.at(-1)
      return { items: await skillCatalogCards(tx, actor, page), categories: categories.map(row => row.category),
        nextCursor: rows.length > query.limit && last ? encodeCursor(last.published_at, last.cursor_id) : null }
    })
  }

  skillItemsPage(actor: Actor, query: SkillMarketPageQuery): Promise<MarketItemPage> {
    const { values } = marketItemFilters(actor, { ...query, kind: 'skill' }, true)
    const offset = (query.page - 1) * query.limit
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      // Rank identifiers only, then load full records for the selected page. The
      // count, clamped offset and records all come from one statement snapshot.
      const rows = await tx.rows<NumberedItemRow>(`
        SELECT ${listedFields}, selected.total, selected.page_start
        FROM (
          WITH ranked_items AS (
            SELECT i.id, ROW_NUMBER() OVER (ORDER BY COALESCE(i.published_at, i.created_at) DESC, i.id DESC) AS row_num
            ${marketJoin} WHERE ${marketItemPredicate} AND ${marketItemSearch(tx.engine)}
          ), page_bounds AS (
            SELECT total, CASE WHEN total = 0 THEN 0
              WHEN $8::bigint < total THEN $8::bigint
              ELSE (total - 1) - (total - 1) % $9::bigint END AS page_start
            FROM (SELECT COUNT(*) AS total FROM ranked_items) AS item_count
          )
          SELECT ranked_items.id, ranked_items.row_num, page_bounds.total, page_bounds.page_start
          FROM page_bounds LEFT JOIN ranked_items
            ON ranked_items.row_num > page_bounds.page_start AND ranked_items.row_num <= page_bounds.page_start + $9::bigint
        ) AS selected
        LEFT JOIN market_items i ON i.id = selected.id
        LEFT JOIN market_sources s ON ${marketSourceMatch}
        ORDER BY selected.row_num
      `, [...values, offset, query.limit])
      const first = rows[0]!
      return { items: rows.flatMap(row => row.id === null ? [] : [item(row, row)]),
        total: Number(first.total), page: Number(first.page_start) / query.limit + 1 }
    })
  }

  item(actor: Actor, reference: string, includeHidden = false, requiredKind?: MarketKind): Promise<MarketItem> {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const id = await requireMarketItemId(tx, actor.workspaceId, reference)
      const [row] = await tx.rows<ListedItem>(`
        SELECT ${listedFields} ${marketJoin} WHERE i.workspace_id = $1 AND i.id = CAST($2 AS BIGINT)
          AND ($3::boolean OR (i.status = 'published' AND s.enabled)) AND ($4::text IS NULL OR i.kind = $4)
      `, [actor.workspaceId, id, includeHidden, requiredKind ?? null])
      if (!row) throw new StoreError('NOT_FOUND', 404)
      return item(row, row)
    })
  }

  createSource(actor: Actor, input: CreateMarketSourceInput): Promise<MarketSource> {
    return write('MARKET_SOURCE_CONFLICT', () => this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      await tx.run(`
        INSERT INTO market_sources (workspace_id, source_code, name, name_key, git_provider, repo_url, default_branch, enabled, sort_order, kind, source_type)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'repository')
      `, [actor.workspaceId, input.sourceCode, input.name, comparableName(input.name), input.gitProvider,
        canonicalRepositoryUrl(input.gitProvider, input.repoUrl, input.defaultBranch), input.defaultBranch, input.enabled, input.sortOrder, input.kind])
      return source(await sourceRow(tx, actor.workspaceId, input.sourceCode, 'read'))
    }))
  }

  updateSource(actor: Actor, code: string, patch: UpdateMarketSourceInput, requiredKind?: MarketKind): Promise<MarketSource> {
    return write('MARKET_SOURCE_CONFLICT', () => this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const previous = await sourceRow(tx, actor.workspaceId, code, 'write')
      if (requiredKind && previous.kind !== requiredKind) throw new StoreError('NOT_FOUND', 404)
      if (requiredKind && patch.kind !== undefined && patch.kind !== requiredKind) throw new StoreError('FORBIDDEN', 403)
      const current = source(previous)
      if (current.sourceType === 'official') throw new StoreError('MARKET_SOURCE_OFFICIAL', 409)
      const input = { ...current, ...patch }
      const url = canonicalRepositoryUrl(input.gitProvider, input.repoUrl, input.defaultBranch)
      const kindChanged = input.kind !== previous.kind
      if (kindChanged || url !== previous.repo_url || input.gitProvider !== previous.git_provider) {
        const [claimed] = await tx.rows('SELECT 1 FROM market_items WHERE (workspace_id, source_code) = ($1, $2) LIMIT 1',
          [actor.workspaceId, code])
        if (claimed) throw new StoreError(kindChanged ? 'MARKET_SOURCE_KIND_LOCKED' : 'MARKET_SOURCE_REPOSITORY_LOCKED', 409)
      }
      await tx.run(`
        UPDATE market_sources SET name = $3, name_key = $4, git_provider = $5, repo_url = $6,
          default_branch = $7, enabled = $8, sort_order = $9, kind = $10 WHERE (workspace_id, source_code) = ($1, $2)
      `, [actor.workspaceId, code, input.name, comparableName(input.name), input.gitProvider, url,
        input.defaultBranch, input.enabled, input.sortOrder, input.kind])
      return source(await sourceRow(tx, actor.workspaceId, code, 'read'))
    }))
  }

  createItem(actor: Actor, input: CreateMarketItemInput): Promise<MarketItem> {
    return write('MARKET_ITEM_CONFLICT', () => this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      if (input.status === 'unlisted') throw new StoreError('INVALID_INPUT', 400)
      const origin = await itemSource(tx, actor.workspaceId, input)
      const id = await insertWithIdentity(tx, `
        INSERT INTO market_items (workspace_id, kind, source_code, title, summary, icon_url, author_name,
          author_avatar_url, category, category_key, tags, repo_path, repo_path_type, repo_ref_type, repo_ref, status, published_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
      `, [actor.workspaceId, input.kind, ...itemValues(input), input.status === 'published' ? new Date() : null])
      if (!id) throw new Error('New market item did not return its ID')
      const [row] = await tx.rows<ItemRow>('SELECT * FROM market_items WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)', [actor.workspaceId, id])
      return item(row!, origin)
    }))
  }

  updateItem(actor: Actor, reference: string, patch: UpdateMarketItemInput, requiredKind?: MarketKind): Promise<MarketItem> {
    return write('MARKET_ITEM_CONFLICT', () => this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      await lockInstallWorkspace(tx, actor.workspaceId)
      const id = await requireMarketItemId(tx, actor.workspaceId, reference)
      const [previous] = await tx.rows<ItemRow>(`SELECT * FROM market_items WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT) AND source_type = 'repository' FOR UPDATE`,
        [actor.workspaceId, id])
      if (!previous || (requiredKind && previous.kind !== requiredKind)) throw new StoreError('NOT_FOUND', 404)
      const parsed = createMarketItemSchema.safeParse({ ...itemFields(previous), ...patch })
      if (!parsed.success) throw new StoreError('INVALID_INPUT', 400)
      const input = parsed.data
      const publishedAt = previous.published_at ?? (input.status === 'published' ? new Date() : null)
      if ((input.status === 'draft') !== (publishedAt === null)) throw new StoreError('INVALID_INPUT', 400)
      const origin = await itemSource(tx, actor.workspaceId, input)
      await protectInstalledDirectory(tx, actor.workspaceId, previous, input)
      await tx.run(`
        UPDATE market_items SET source_code = $3, title = $4, summary = $5, icon_url = $6, author_name = $7,
          author_avatar_url = $8, category = $9, category_key = $10, tags = $11, repo_path = $12, repo_path_type = $13,
          repo_ref_type = $14, repo_ref = $15, status = $16, published_at = $17
        WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)
      `, [actor.workspaceId, id, ...itemValues(input), publishedAt])
      const [row] = await tx.rows<ItemRow>('SELECT * FROM market_items WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)', [actor.workspaceId, id])
      return item(row!, origin)
    }))
  }
}
