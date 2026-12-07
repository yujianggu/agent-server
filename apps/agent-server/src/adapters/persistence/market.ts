import { randomUUID } from 'node:crypto'
import { createMarketItemSchema, idSchema } from '@agent-server/protocol'
import type {
  CreateMarketItemInput, CreateMarketSourceInput, MarketItem, MarketItems, MarketKind, MarketSource, UpdateMarketItemInput,
  UpdateMarketSourceInput,
} from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { canonicalRepositoryUrl, marketBrowseUrl } from '../../modules/marketplace/links.js'
import type { MarketplaceRepository, MarketQuery } from '../../modules/marketplace/marketplace-repository.js'
import type { Database, Transaction } from './database.js'
import { directoryNameKey } from './directory-names.js'
import { checkAccess, StoreError } from './model.js'

type SourceRow = {
  source_code: string; kind: MarketKind; name: string; git_provider: MarketSource['gitProvider']; repo_url: string;
  default_branch: string; enabled: boolean; sort_order: number;
}
type ItemRow = {
  item_id: string; source_code: string; kind: MarketItem['kind']; title: string; summary: string; icon_url: string | null;
  author_name: string | null; author_avatar_url: string | null; category: string | null; tags: string[]; repo_path: string;
  repo_path_type: MarketItem['repoPathType']; repo_ref_type: MarketItem['repoRefType']; repo_ref: string | null;
  status: MarketItem['status']; published_at: Date | null;
}
type ListedItem = ItemRow & Pick<SourceRow, 'name' | 'git_provider' | 'repo_url' | 'default_branch'> & { sort_time: Date }

const marketJoin = `FROM market_items i JOIN market_sources s
  ON (i.workspace_id, i.source_code, i.kind) = (s.workspace_id, s.source_code, s.kind)`
const sourceFields = 'source_code, kind, name, git_provider, repo_url, default_branch, enabled, sort_order'
const listedFields = 'i.*, s.name, s.git_provider, s.repo_url, s.default_branch'

function source(row: SourceRow): MarketSource {
  return { sourceCode: row.source_code, kind: row.kind, name: row.name, gitProvider: row.git_provider, repoUrl: row.repo_url,
    defaultBranch: row.default_branch, enabled: row.enabled, sortOrder: row.sort_order }
}

function itemFields(row: ItemRow): CreateMarketItemInput {
  return {
    sourceCode: row.source_code, kind: row.kind, title: row.title, summary: row.summary, iconUrl: row.icon_url,
    authorName: row.author_name, authorAvatarUrl: row.author_avatar_url, category: row.category, tags: row.tags,
    repoPath: row.repo_path, repoPathType: row.repo_path_type, repoRefType: row.repo_ref_type, repoRef: row.repo_ref,
    status: row.status,
  }
}

function item(row: ItemRow, origin: Pick<SourceRow, 'name' | 'repo_url' | 'git_provider' | 'default_branch'>): MarketItem {
  const fields = itemFields(row)
  return { ...fields, id: row.item_id, sourceName: origin.name, publishedAt: row.published_at?.toISOString() ?? null,
    browseUrl: marketBrowseUrl({ repoUrl: origin.repo_url, gitProvider: origin.git_provider, defaultBranch: origin.default_branch }, fields) }
}

function comparableName(value: string): string {
  const normalized = directoryNameKey(value)
  if (Buffer.byteLength(normalized) > 256) throw new StoreError('INVALID_INPUT', 400)
  return normalized
}

function cursorKey(cursor?: string): [string | null, string | null] {
  if (cursor === undefined) return [null, null]
  try {
    const buffer = Buffer.from(cursor, 'base64url')
    const value: unknown = JSON.parse(buffer.toString('utf8'))
    if (buffer.toString('base64url') === cursor && Array.isArray(value) && value.length === 2
      && typeof value[0] === 'string' && new Date(value[0]).toISOString() === value[0]
      && typeof value[1] === 'string' && idSchema.safeParse(value[1]).success) return [value[0], value[1]]
  } catch {
    // All malformed cursors use the same public error.
  }
  throw new StoreError('INVALID_CURSOR', 400)
}

async function sourceRow(tx: Transaction, workspaceId: string, code: string, lock: 'read' | 'write'): Promise<SourceRow> {
  const [row] = await tx.rows<SourceRow>(`
    SELECT ${sourceFields} FROM market_sources WHERE (workspace_id, source_code) = ($1, $2)
    ${lock === 'write' ? 'FOR UPDATE' : 'FOR SHARE'}
  `, [workspaceId, code])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  return row
}

async function itemSource(tx: Transaction, workspaceId: string, input: CreateMarketItemInput): Promise<SourceRow> {
  const origin = await sourceRow(tx, workspaceId, input.sourceCode, 'read')
  if (origin.kind !== input.kind) throw new StoreError('MARKET_SOURCE_KIND_MISMATCH', 400)
  return origin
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
  constructor(private readonly database: Database) {}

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
    const [time, id] = cursorKey(query.cursor)
    const category = query.category ? comparableName(query.category) : null
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const predicate = `i.workspace_id = $1 AND i.kind = $2 AND ($3::text IS NULL OR i.source_code = $3)
        AND ($4::boolean OR (i.status = 'published' AND s.enabled)) AND ($5::text IS NULL OR i.status = $5)`
      const base = [actor.workspaceId, query.kind, query.sourceCode ?? null, includeHidden, query.status ?? null]
      const timeOrder = includeHidden ? 'COALESCE(i.published_at, i.created_at)' : 'i.published_at'
      const search = tx.engine === 'mysql' ? `JSON_TABLE(i.tags, '$[*]' COLUMNS (value VARCHAR(80) PATH '$')) t`
        : tx.engine === 'sqlite' ? 'json_each(i.tags) t' : 'unnest(i.tags) t(value)'
      const rows = await tx.rows<ListedItem>(`
        SELECT ${listedFields}, ${timeOrder} AS sort_time ${marketJoin}
        WHERE ${predicate} AND ($6::text IS NULL OR i.category_key = $6)
          AND ($7::text IS NULL OR strpos(lower(i.title), lower($7)) > 0 OR strpos(lower(i.summary), lower($7)) > 0
            OR strpos(lower(i.author_name), lower($7)) > 0
            OR EXISTS (SELECT 1 FROM ${search} WHERE strpos(lower(t.value), lower($7)) > 0))
          AND ($8::timestamptz IS NULL OR (${timeOrder}, i.item_id) < ($8::timestamptz, $9::uuid))
        ORDER BY sort_time DESC, i.item_id DESC LIMIT $10
      `, [...base, category, query.q ?? null, time, id, query.limit + 1])
      const categories = await tx.rows<{ category: string }>(`
        SELECT MIN(i.category) AS category ${marketJoin}
        WHERE ${predicate} AND i.category_key IS NOT NULL
        GROUP BY i.category_key ORDER BY category
      `, base)
      const page = rows.slice(0, query.limit)
      const last = page.at(-1)
      return { items: page.map(row => item(row, row)), categories: categories.map(row => row.category),
        nextCursor: rows.length > query.limit && last
          ? Buffer.from(JSON.stringify([last.sort_time.toISOString(), last.item_id])).toString('base64url') : null }
    })
  }

  item(actor: Actor, id: string, includeHidden = false): Promise<MarketItem> {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const [row] = await tx.rows<ListedItem>(`
        SELECT ${listedFields} ${marketJoin} WHERE (i.workspace_id, i.item_id) = ($1, $2)
          AND ($3::boolean OR (i.status = 'published' AND s.enabled))
      `, [actor.workspaceId, id, includeHidden])
      if (!row) throw new StoreError('NOT_FOUND', 404)
      return item(row, row)
    })
  }

  createSource(actor: Actor, input: CreateMarketSourceInput): Promise<MarketSource> {
    return write('MARKET_SOURCE_CONFLICT', () => this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      await tx.run(`
        INSERT INTO market_sources (workspace_id, source_code, name, name_key, git_provider, repo_url, default_branch, enabled, sort_order, kind)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      `, [actor.workspaceId, input.sourceCode, input.name, comparableName(input.name), input.gitProvider,
        canonicalRepositoryUrl(input.gitProvider, input.repoUrl), input.defaultBranch, input.enabled, input.sortOrder, input.kind])
      return source(await sourceRow(tx, actor.workspaceId, input.sourceCode, 'read'))
    }))
  }

  updateSource(actor: Actor, code: string, patch: UpdateMarketSourceInput): Promise<MarketSource> {
    return write('MARKET_SOURCE_CONFLICT', () => this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const previous = await sourceRow(tx, actor.workspaceId, code, 'write')
      const input = { ...source(previous), ...patch }
      const url = canonicalRepositoryUrl(input.gitProvider, input.repoUrl)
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
      const id = randomUUID()
      await tx.run(`
        INSERT INTO market_items (workspace_id, item_id, kind, source_code, title, summary, icon_url, author_name,
          author_avatar_url, category, category_key, tags, repo_path, repo_path_type, repo_ref_type, repo_ref, status, published_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::timestamptz)
      `, [actor.workspaceId, id, input.kind, ...itemValues(input), input.status === 'published' ? new Date() : null])
      const [row] = await tx.rows<ItemRow>('SELECT * FROM market_items WHERE (workspace_id, item_id) = ($1, $2)', [actor.workspaceId, id])
      return item(row!, origin)
    }))
  }

  updateItem(actor: Actor, id: string, patch: UpdateMarketItemInput): Promise<MarketItem> {
    return write('MARKET_ITEM_CONFLICT', () => this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const [previous] = await tx.rows<ItemRow>('SELECT * FROM market_items WHERE (workspace_id, item_id) = ($1, $2) FOR UPDATE',
        [actor.workspaceId, id])
      if (!previous) throw new StoreError('NOT_FOUND', 404)
      const parsed = createMarketItemSchema.safeParse({ ...itemFields(previous), ...patch })
      if (!parsed.success) throw new StoreError('INVALID_INPUT', 400)
      const input = parsed.data
      const publishedAt = previous.published_at ?? (input.status === 'published' ? new Date() : null)
      if ((input.status === 'draft') !== (publishedAt === null)) throw new StoreError('INVALID_INPUT', 400)
      const origin = await itemSource(tx, actor.workspaceId, input)
      await tx.run(`
        UPDATE market_items SET source_code = $3, title = $4, summary = $5, icon_url = $6, author_name = $7,
          author_avatar_url = $8, category = $9, category_key = $10, tags = $11, repo_path = $12, repo_path_type = $13,
          repo_ref_type = $14, repo_ref = $15, status = $16, published_at = $17::timestamptz
        WHERE (workspace_id, item_id) = ($1, $2)
      `, [actor.workspaceId, id, ...itemValues(input), publishedAt])
      const [row] = await tx.rows<ItemRow>('SELECT * FROM market_items WHERE (workspace_id, item_id) = ($1, $2)', [actor.workspaceId, id])
      return item(row!, origin)
    }))
  }
}
