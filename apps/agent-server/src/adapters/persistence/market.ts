import { hasEnabledDictionaryValue } from './enabled-dictionary-values.js'
import type { SkillInstallSync } from '../../modules/managed-skills/install-sync.js'
import { lockInstallCatalog } from './skill-install-git-operations.js'
import { adminCreateMarketSourceSchema, createMarketItemSchema, marketItemIdSchema, marketItemReferenceSchema } from '@agent-server/protocol'
import type {
  AdminCreateMarketSourceInput, AdminUpdateMarketSourceInput, CreateMarketItemInput, CreateMarketSourceInput, MarketItem, MarketItemPage, MarketItems, MarketKind, MarketSource, RepositoryMarketSource, UpdateMarketItemInput,
  SkillMarketItem, SkillMarketItems,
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
type SourceRow = RepositoryRow | (SourceFields & {
  source_type: 'official'; git_provider: RepoFields['git_provider'] | null; repo_url: string | null; default_branch: string | null;
})
type ItemRow = {
  id: number | string; source_code: string; kind: MarketItem['kind']; title: string; summary: string; icon_url: string | null;
  author_name: string | null; author_avatar_url: string | null; category: string | null; tags: string[]; repo_path: string;
  repo_path_type: MarketItem['repoPathType']; repo_ref_type: MarketItem['repoRefType']; repo_ref: string | null;
  status: MarketItem['status']; published_at: Date | null;
}
type ListedItem = ItemRow & RepoFields & { name: string }
type NumberedItemRow = (ListedItem | { id: null }) & { total: number | string; page_start: number | string }

const marketSourceMatch = `(i.source_code, i.kind) = (s.source_code, s.kind) AND i.source_type = 'repository' AND s.source_type = 'repository'`
const marketJoin = `FROM market_items i JOIN market_sources s ON ${marketSourceMatch}`
const marketItemPredicate = `i.kind = $1 AND ($2::text IS NULL OR i.source_code = $2)
  AND ($3::boolean OR (i.status = 'published' AND s.enabled)) AND ($4::text IS NULL OR i.status = $4)`
const sourceFields = 'source_code, source_type, kind, name, git_provider, repo_url, default_branch, enabled, sort_order'
const listedFields = 'i.*, s.name, s.git_provider, s.repo_url, s.default_branch'

function marketTags(engine: Transaction['engine']) {
  return engine === 'mysql' ? `JSON_TABLE(i.tags, '$[*]' COLUMNS (value VARCHAR(80) PATH '$')) t`
    : engine === 'sqlite' ? 'json_each(i.tags) t' : 'unnest(i.tags) t(value)'
}

function marketItemSearch(engine: Transaction['engine']) {
  return `($5::text IS NULL OR i.category_key = $5)
    AND ($6::text IS NULL OR strpos(lower(i.title), lower($6)) > 0 OR strpos(lower(i.summary), lower($6)) > 0
      OR strpos(lower(i.author_name), lower($6)) > 0 OR EXISTS (SELECT 1 FROM ${marketTags(engine)} WHERE strpos(lower(t.value), lower($6)) > 0))`
}

// Repository rows supply their own metadata. For official rows the pinned release
// supplies the icon and the current directory records supply the author and classification.
const skillCatalogJoin = `FROM market_items i JOIN market_sources s
  ON (i.source_code, i.kind, i.source_type) = (s.source_code, s.kind, s.source_type)
  LEFT JOIN managed_skill_market_publications r ON (r.skill_id, r.request_id) = (i.skill_id, i.request_id)
  LEFT JOIN managed_skill_installable_versions v ON (v.skill_id, v.version_number) = (r.skill_id, r.version_number)
  LEFT JOIN managed_skills m ON m.skill_id = i.skill_id
  LEFT JOIN users u ON u.user_id = m.created_by_user_id
  LEFT JOIN skill_market_categories c ON c.category_id = r.category_id`
const catalogCategory = 'COALESCE(c.name, i.category)'
const catalogCategoryKey = 'COALESCE(c.name_key, i.category_key)'
const skillCatalogPredicate = `i.kind = 'skill' AND i.status = 'published' AND s.enabled
  AND (i.source_type = 'repository' OR (v.skill_id IS NOT NULL AND m.archived_at IS NULL AND c.category_id IS NOT NULL))
  AND ($1::text IS NULL OR i.source_code = $1)`
const managedRecords = packageRecords('skill')

type OfficialCatalogRow = Pick<MarketRow, 'skill_id' | 'icon' | 'request_id' | 'version_number' | 'market_commit' | 'category_id'> & {
  source_type: 'official'; id: number | string; title: string; summary: string; source_code: string; name: string;
  published_at: Date; release_published_at: Date; owner_name: string; category_name: string;
}
type CatalogRow = OfficialCatalogRow | (ListedItem & { source_type: 'repository'; published_at: Date })

function skillCatalogSearch(engine: Transaction['engine']) {
  return `($2::text IS NULL OR strpos(lower(i.title), lower($2)) > 0 OR strpos(lower(i.summary), lower($2)) > 0
    OR strpos(lower(COALESCE(u.display_name, i.author_name)), lower($2)) > 0 OR strpos(lower(i.skill_id), lower($2)) > 0
    OR EXISTS (SELECT 1 FROM ${marketTags(engine)} WHERE strpos(lower(t.value), lower($2)) > 0))`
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

function marketItemFilters(query: MarketQuery, includeHidden: boolean) {
  const base = [query.kind, query.sourceCode ?? null, includeHidden, query.status ?? null]
  const category = query.category ? comparableName(query.category) : null
  return { base, values: [...base, category, query.q ?? null] }
}

function source(row: RepositoryRow): RepositoryMarketSource
function source(row: SourceRow): MarketSource
function source(row: SourceRow): MarketSource {
  const fields = { sourceCode: row.source_code, kind: row.kind, name: row.name, enabled: row.enabled, sortOrder: row.sort_order }
  if (row.source_type === 'official') {
    return { ...fields, sourceType: 'official', gitProvider: row.git_provider, repoUrl: row.repo_url, defaultBranch: row.default_branch }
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
    join: legacy ? 'JOIN market_item_legacy_ids legacy ON legacy.item_id = i.id' : '',
    filter: cursor ? `AND (${timeOrder}, ${identity}) < ($${parameter}, ${reference})` : '',
    values: cursor ? [cursor.time, cursor.reference.toLowerCase()] : [],
  }
}

function encodeCursor(time: Date, id: number | string) {
  return Buffer.from(JSON.stringify([time.toISOString(), String(id)])).toString('base64url')
}

async function sourceRow(tx: Transaction, code: string, lock: 'read' | 'write'): Promise<SourceRow> {
  const [row] = await tx.rows<SourceRow>(`
    SELECT ${sourceFields} FROM market_sources WHERE source_code = $1
    ${lock === 'write' ? 'FOR UPDATE' : 'FOR SHARE'}
  `, [code])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  return row
}

async function itemSource(tx: Transaction, input: CreateMarketItemInput): Promise<RepositoryRow> {
  const origin = await sourceRow(tx, input.sourceCode, 'read')
  if (origin.kind !== input.kind) throw new StoreError('MARKET_SOURCE_KIND_MISMATCH', 400)
  if (origin.source_type === 'official') throw new StoreError('MARKET_SOURCE_OFFICIAL', 409)
  return origin
}

async function publishedSkill(tx: Transaction, id: string): Promise<RepositorySkillPackage> {
  const [row] = await tx.rows<ItemRow>(`SELECT * FROM market_items
    WHERE id = CAST($1 AS BIGINT) AND kind = 'skill' AND source_type = 'repository' AND status = 'published' FOR UPDATE`, [id])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  const origin = await sourceRow(tx, row.source_code, 'read')
  if (origin.kind !== 'skill' || origin.source_type !== 'repository' || !origin.enabled) throw new StoreError('NOT_FOUND', 404)
  return { item: item(row, origin), source: source(origin) }
}

async function protectInstalledDirectory(tx: Transaction, previous: ItemRow, input: CreateMarketItemInput) {
  if (previous.kind !== 'skill') return
  const oldDirectory = repositorySkillDirectory({ repoPath: previous.repo_path, repoPathType: previous.repo_path_type })
  if (previous.source_code === input.sourceCode && oldDirectory === repositorySkillDirectory(input)) return
  // Install and refresh take the same market_items row lock before using or creating snapshots.
  const key = [String(previous.id)]
  const [used] = await tx.rows(`SELECT 1 FROM managed_skill_installations
    WHERE repository_item_id = CAST($1 AS BIGINT) LIMIT 1`, key)
  const [pending] = await tx.rows(`SELECT 1 FROM skill_install_git_operations WHERE skill_key = $1 AND source = 'repository' AND kind = 'install' AND status = 'pending' LIMIT 1`,
    [await repositorySkillKey(tx, String(previous.id))])
  if (used || pending) throw new StoreError('MARKET_SKILL_DIRECTORY_INSTALLED', 409)
  await tx.run('DELETE FROM repository_skill_snapshots WHERE item_id = CAST($1 AS BIGINT)', key)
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

async function validateSourceKind(tx: Transaction, kind: MarketKind) {
  if (!await hasEnabledDictionaryValue(tx, 'market_kinds', kind)) throw new StoreError('MARKET_SOURCE_KIND_INVALID', 400)
}

function sourceRepositoryUrl(input: AdminCreateMarketSourceInput) {
  return input.sourceType === 'repository' ? canonicalRepositoryUrl(input.gitProvider, input.repoUrl, input.defaultBranch) : input.repoUrl
}

async function sourceInUse(tx: Transaction, previous: SourceRow): Promise<boolean> {
  const [card] = await tx.rows('SELECT 1 FROM market_items WHERE source_code = $1 LIMIT 1', [previous.source_code])
  if (card || previous.source_type !== 'official' || previous.kind !== 'plugin') return !!card
  // Managed plugin listings are grouped under the unique official plugin source.
  const [listing] = await tx.rows('SELECT 1 FROM managed_plugin_listings LIMIT 1')
  return !!listing
}

export class MarketQueries implements MarketplaceRepository {
  readonly skillInstallations: RepositorySkillInstallationQueries

  constructor(private readonly database: Database, installedSync?: SkillInstallSync) {
    this.skillInstallations = new RepositorySkillInstallationQueries(database, publishedSkill, installedSync)
  }

  sources(actor: Actor, kind: MarketKind | undefined, includeDisabled = false): Promise<MarketSource[]> {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const rows = await tx.rows<SourceRow>(`
        SELECT ${sourceFields} FROM market_sources WHERE ($1::text IS NULL OR kind = $1) AND ($2::boolean OR enabled)
        ORDER BY sort_order, source_code
      `, [kind ?? null, includeDisabled])
      return rows.map(source)
    })
  }

  items(actor: Actor, query: MarketQuery, includeHidden = false): Promise<MarketItems> {
    const cursor = cursorKey(query.cursor)
    const { base, values } = marketItemFilters(query, includeHidden)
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
    const base = [query.sourceCode ?? null, query.q ?? null]
    const category = query.category ? comparableName(query.category) : null
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const filter = `WHERE ${skillCatalogPredicate} AND ${skillCatalogSearch(tx.engine)}`
      const paging = cursorPage(cursor, 'i.published_at', 4)
      const pageArgs = [...base, category, ...paging.values]
      const rows = await tx.rows<CatalogRow & { cursor_id: number | string }>(`
        SELECT ${listedFields}, u.display_name AS owner_name, v.icon, c.name AS category_name,
          r.version_number, r.market_commit, r.category_id, r.published_at AS release_published_at,
          ${paging.identity} AS cursor_id
        ${skillCatalogJoin} ${paging.join} ${filter} AND ($3::text IS NULL OR ${catalogCategoryKey} = $3)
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
    const { values } = marketItemFilters({ ...query, kind: 'skill' }, true)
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
              WHEN $7::bigint < total THEN $7::bigint
              ELSE (total - 1) - (total - 1) % $8::bigint END AS page_start
            FROM (SELECT COUNT(*) AS total FROM ranked_items) AS item_count
          )
          SELECT ranked_items.id, ranked_items.row_num, page_bounds.total, page_bounds.page_start
          FROM page_bounds LEFT JOIN ranked_items
            ON ranked_items.row_num > page_bounds.page_start AND ranked_items.row_num <= page_bounds.page_start + $8::bigint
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
      const id = await requireMarketItemId(tx, reference)
      const [row] = await tx.rows<ListedItem>(`
        SELECT ${listedFields} ${marketJoin} WHERE i.id = CAST($1 AS BIGINT)
          AND ($2::boolean OR (i.status = 'published' AND s.enabled)) AND ($3::text IS NULL OR i.kind = $3)
      `, [id, includeHidden, requiredKind ?? null])
      if (!row) throw new StoreError('NOT_FOUND', 404)
      return item(row, row)
    })
  }

  createSource(actor: Actor, fields: CreateMarketSourceInput | AdminCreateMarketSourceInput): Promise<MarketSource> {
    const input = 'sourceType' in fields ? fields : { ...fields, sourceType: 'repository' as const }
    return write('MARKET_SOURCE_CONFLICT', () => this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      await validateSourceKind(tx, input.kind)
      await tx.run(`
        INSERT INTO market_sources (source_code, name, git_provider, repo_url, default_branch, enabled, sort_order, kind, source_type)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `, [input.sourceCode, input.name, input.gitProvider, sourceRepositoryUrl(input), input.defaultBranch,
        input.enabled, input.sortOrder, input.kind, input.sourceType])
      return source(await sourceRow(tx, input.sourceCode, 'read'))
    }))
  }

  updateSource(actor: Actor, code: string, patch: AdminUpdateMarketSourceInput, scope?: MarketKind | 'allSources'): Promise<MarketSource> {
    return write('MARKET_SOURCE_CONFLICT', () => this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const previous = await sourceRow(tx, code, 'write')
      if (scope && scope !== 'allSources') {
        if (previous.kind !== scope) throw new StoreError('NOT_FOUND', 404)
        if (patch.kind !== undefined && patch.kind !== scope) throw new StoreError('FORBIDDEN', 403)
      }
      if (scope !== 'allSources' && (previous.source_type === 'official' || patch.sourceType === 'official')) {
        throw new StoreError('MARKET_SOURCE_OFFICIAL', 409)
      }
      const fields = { ...source(previous), ...patch }
      const parsed = adminCreateMarketSourceSchema.safeParse(fields)
      if (!parsed.success) throw new StoreError('INVALID_INPUT', 400)
      const input = parsed.data
      const url = sourceRepositoryUrl(input)
      const kindChanged = input.kind !== previous.kind
      if (kindChanged) await validateSourceKind(tx, input.kind)
      const typeChanged = input.sourceType !== previous.source_type
      const repoChanged = input.sourceType === 'repository' && (url !== previous.repo_url || input.gitProvider !== previous.git_provider)
      if ((kindChanged || typeChanged || repoChanged) && await sourceInUse(tx, previous)) {
        throw new StoreError(typeChanged ? 'MARKET_SOURCE_IN_USE' : kindChanged ? 'MARKET_SOURCE_KIND_LOCKED' : 'MARKET_SOURCE_REPOSITORY_LOCKED', 409)
      }
      await tx.run(`
        UPDATE market_sources SET name = $2, git_provider = $3, repo_url = $4,
          default_branch = $5, enabled = $6, sort_order = $7, kind = $8, source_type = $9 WHERE source_code = $1
      `, [code, input.name, input.gitProvider, url, input.defaultBranch, input.enabled, input.sortOrder, input.kind, input.sourceType])
      return source(await sourceRow(tx, code, 'read'))
    }))
  }

  deleteSource(actor: Actor, code: string): Promise<string> {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const previous = await sourceRow(tx, code, 'write')
      if (await sourceInUse(tx, previous)) throw new StoreError('MARKET_SOURCE_IN_USE', 409)
      await tx.run('DELETE FROM market_sources WHERE source_code = $1', [code])
      return code
    })
  }

  createItem(actor: Actor, input: CreateMarketItemInput): Promise<MarketItem> {
    return write('MARKET_ITEM_CONFLICT', () => this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      if (input.status === 'unlisted') throw new StoreError('INVALID_INPUT', 400)
      const origin = await itemSource(tx, input)
      const id = await insertWithIdentity(tx, `
        INSERT INTO market_items (kind, source_code, title, summary, icon_url, author_name,
          author_avatar_url, category, category_key, tags, repo_path, repo_path_type, repo_ref_type, repo_ref, status, published_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
      `, [input.kind, ...itemValues(input), input.status === 'published' ? new Date() : null])
      if (!id) throw new Error('New market item did not return its ID')
      const [row] = await tx.rows<ItemRow>('SELECT * FROM market_items WHERE id = CAST($1 AS BIGINT)', [id])
      return item(row!, origin)
    }))
  }

  updateItem(actor: Actor, reference: string, patch: UpdateMarketItemInput, requiredKind?: MarketKind): Promise<MarketItem> {
    return write('MARKET_ITEM_CONFLICT', () => this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      await lockInstallCatalog(tx)
      const id = await requireMarketItemId(tx, reference)
      const [previous] = await tx.rows<ItemRow>(`SELECT * FROM market_items WHERE id = CAST($1 AS BIGINT) AND source_type = 'repository' FOR UPDATE`,
        [id])
      if (!previous || (requiredKind && previous.kind !== requiredKind)) throw new StoreError('NOT_FOUND', 404)
      const parsed = createMarketItemSchema.safeParse({ ...itemFields(previous), ...patch })
      if (!parsed.success) throw new StoreError('INVALID_INPUT', 400)
      const input = parsed.data
      const publishedAt = previous.published_at ?? (input.status === 'published' ? new Date() : null)
      if ((input.status === 'draft') !== (publishedAt === null)) throw new StoreError('INVALID_INPUT', 400)
      const origin = await itemSource(tx, input)
      await protectInstalledDirectory(tx, previous, input)
      await tx.run(`
        UPDATE market_items SET source_code = $2, title = $3, summary = $4, icon_url = $5, author_name = $6,
          author_avatar_url = $7, category = $8, category_key = $9, tags = $10, repo_path = $11, repo_path_type = $12,
          repo_ref_type = $13, repo_ref = $14, status = $15, published_at = $16
        WHERE id = CAST($1 AS BIGINT)
      `, [id, ...itemValues(input), publishedAt])
      const [row] = await tx.rows<ItemRow>('SELECT * FROM market_items WHERE id = CAST($1 AS BIGINT)', [id])
      return item(row!, origin)
    }))
  }
}
