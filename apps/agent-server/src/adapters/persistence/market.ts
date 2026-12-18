import { createHash } from 'node:crypto'
import { MarketSourceSync, type MarketSyncOptions } from './market-sync.js'
import { assertNoSync, addExclusion, syncSource } from './market-sync-records.js'
import { cardReferences } from './market-card-references.js'
import { normalizeSkillCode } from '../../modules/managed-skills/validate-source.js'
import { fetchRepositorySkillCode, packageDirectory } from '../../modules/marketplace/repository-skill-files.js'
import { ServiceError } from '../../service-error.js'
import { hasEnabledDictionaryValue } from './enabled-dictionary-values.js'
import type { SkillInstallSync } from '../../modules/managed-skills/install-sync.js'
import { lockInstallCatalog } from './skill-install-git-operations.js'
import { adminCreateMarketSourceSchema, createMarketItemSchema, marketItemIdSchema, marketItemReferenceSchema } from '@agent-server/protocol'
import type {
  AdminCreateMarketSourceInput, AdminUpdateMarketSourceInput, CreateMarketItemInput, CreateMarketSourceInput, MarketItem, MarketItemPage, MarketItems, MarketKind, MarketSource, RepositoryMarketSource,
  SkillMarketItem, SkillMarketItems, MarketGitCredential,
} from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { installationView, marketPublicationView, packageRecords, packageKinds, packageTransaction, storage, skillView, type MarketRow } from '../../modules/managed-skills/records.js'
import { canonicalRepositoryUrl, marketBrowseUrl, officialRepositoryUrl, repositorySkillDirectory } from '../../modules/marketplace/links.js'
import type { MarketplaceRepository, MarketItemPatch, MarketQuery, OfficialSourceBinding, RepositorySkillPackage, ReviewedMarketCard, SkillCatalogQuery, SkillMarketPageQuery } from '../../modules/marketplace/marketplace-repository.js'
import type { Database, Transaction } from './database.js'
import { openMarketCredential, sealMarketCredential } from './market-credentials.js'
import { directoryNameKey } from './directory-names.js'
import { RepositorySkillInstallationQueries } from './repository-skill-installations.js'
import { checkAccess, StoreError } from './model.js'
import { insertWithIdentity } from './generated-identity.js'
import { requireMarketItemId } from './market-item-identity.js'

type SourceFields = {
  skills_root: string; last_market_commit: string | null; last_synced_at: Date | null; sync_status: string | null;
  source_code: string; kind: MarketKind; name: string; enabled: boolean; sort_order: number;
}
type RepoFields = { git_provider: RepositoryMarketSource['gitProvider']; repo_url: string; default_branch: string }
type RepositoryRow = SourceFields & RepoFields & { source_type: 'repository' }
type SourceRow = RepositoryRow | (SourceFields & {
  source_type: 'official'; git_provider: RepoFields['git_provider'] | null; repo_url: string | null; default_branch: string | null;
})
type StoredSource = SourceRow & { git_credential_ciphertext: string | null }
type ItemRow = {
  sync_managed:boolean; version_number:number|null; metadata_overrides:Record<string,boolean>|null;
  skill_code: string | null; plugin_code: string | null;
  id: number | string; source_code: string; kind: MarketItem['kind']; title: string; summary: string; icon_url: string | null;
  author_name: string | null; author_avatar_url: string | null; category: string | null; tags: string[]; repo_path: string;
  repo_path_type: MarketItem['repoPathType']; repo_ref_type: MarketItem['repoRefType']; repo_ref: string | null;
  status: MarketItem['status']; published_at: Date | null; updated_at: Date; market_commit: string | null;
}
type ListedItem = ItemRow & RepoFields & { name: string }
type NumberedItemRow = ((ListedItem & { syncing?: number }) | { id: null }) & { total: number | string; page_start: number | string }

const marketSourceMatch = `(i.source_code, i.kind) = (s.source_code, s.kind) AND i.source_type = 'repository' AND s.source_type = 'repository'`
const marketJoin = `FROM market_items i JOIN market_sources s ON ${marketSourceMatch}`
const marketItemPredicate = `i.kind = $1 AND ($2::text IS NULL OR i.source_code = $2)
  AND ($3::boolean OR (i.status = 'published' AND s.enabled)) AND ($4::text IS NULL OR i.status = $4)`
const sourceFields = 'source_code, source_type, kind, name, git_provider, repo_url, default_branch, enabled, sort_order, skills_root, last_market_commit, last_synced_at, sync_status'
const listedFields = 'i.*, s.name, s.git_provider, s.repo_url, s.default_branch'

function marketTags(engine: Transaction['engine']) {
  return engine === 'mysql' ? `JSON_TABLE(i.tags, '$[*]' COLUMNS (value VARCHAR(80) PATH '$')) t`
    : engine === 'sqlite' ? 'json_each(i.tags) t' : 'unnest(i.tags) t(value)'
}

function marketItemSearch(engine: Transaction['engine']) {
  return `($5::text IS NULL OR i.category_key = $5)
    AND ($6::text IS NULL OR strpos(lower(i.title), lower($6)) > 0 OR strpos(lower(i.summary), lower($6)) > 0
      OR strpos(lower(COALESCE(i.skill_code, i.plugin_code)), lower($6)) > 0 OR strpos(lower(i.author_name), lower($6)) > 0 OR EXISTS (SELECT 1 FROM ${marketTags(engine)} WHERE strpos(lower(t.value), lower($6)) > 0))`
}

// Repository rows supply their own metadata. For official rows the pinned release
// supplies the icon and the current directory records supply the author and classification.
function catalogQuery(kind: MarketKind) {
  const { marketId } = packageKinds[kind]
  const join = `FROM market_items i JOIN market_sources s
    ON (i.source_code, i.kind, i.source_type) = (s.source_code, s.kind, s.source_type)
    LEFT JOIN managed_package_releases r ON (r.package_kind, r.package_id, r.request_id) = (i.kind, i.${marketId}, i.request_id)
    LEFT JOIN managed_package_versions v ON (v.package_kind, v.package_id, v.version_number) = (r.package_kind, r.package_id, r.version_number)
    LEFT JOIN managed_packages m ON m.package_kind = i.kind AND m.id = i.${marketId}
    LEFT JOIN users u ON u.user_id = m.created_by_user_id
    LEFT JOIN market_categories c ON c.category_id = r.category_id`
  const predicate = `i.kind = '${kind === 'plugin' ? 'plugin' : 'skill'}' AND i.status = 'published' AND s.enabled
    AND (i.source_type = 'repository' OR (v.package_id IS NOT NULL AND m.archived_at IS NULL AND c.category_id IS NOT NULL))
    AND ($1::text IS NULL OR i.source_code = $1)`
  const extra = kind === 'plugin' ? ', v.package_version, v.package_digest' : ''
  return { join, predicate, extra }
}
const catalogCategory = 'COALESCE(c.name, i.category)'
const catalogCategoryKey = 'COALESCE(c.name_key, i.category_key)'

type OfficialCatalogRow = Pick<MarketRow, 'skill_code' | 'skill_id' | 'icon' | 'request_id' | 'version_number' | 'market_commit' | 'category_id'> & {
  plugin_id: string | null; plugin_code: string | null;
  source_type: 'official'; id: number | string; title: string; summary: string; source_code: string; name: string;
  published_at: Date; release_published_at: Date; owner_name: string; category_name: string;
}
type CatalogRow = OfficialCatalogRow | (ListedItem & { source_type: 'repository'; published_at: Date })

function skillCatalogSearch(engine: Transaction['engine']) {
  return `($2::text IS NULL OR strpos(lower(i.title), lower($2)) > 0 OR strpos(lower(i.summary), lower($2)) > 0
    OR strpos(lower(COALESCE(u.display_name, i.author_name)), lower($2)) > 0 OR strpos(lower(COALESCE(i.skill_code, i.plugin_code)), lower($2)) > 0
    OR EXISTS (SELECT 1 FROM ${marketTags(engine)} WHERE strpos(lower(t.value), lower($2)) > 0))`
}

async function catalogCards(tx: Transaction, actor: Actor, rows: CatalogRow[], kind: MarketKind): Promise<SkillMarketItem[]> {
  const managedRecords = packageRecords(kind)
  const skillIds = rows.flatMap(row => row.source_type === 'official' ? [String(row.plugin_id ?? row.skill_id)] : [])
  const installations = new Map((await managedRecords.installedRows(tx, actor, skillIds))
    .map(row => [String(row.skill_id), installationView(row)]))
  return rows.map(row => {
    if (row.source_type === 'repository') return { sourceType: 'repository', item: item(row, row) }
    return { sourceType: 'official', id: String(row.id), sourceCode: row.source_code, sourceName: row.name,
      item: {
        skill: skillView({ ...row, skill_code: row.plugin_code ?? row.skill_code, name: row.title, author_name: row.owner_name }),
        publication: marketPublicationView({ ...row, category: row.category_name, enabled: true, published_at: row.release_published_at }),
        installation: installations.get(String(row.plugin_id ?? row.skill_id)) ?? null,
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
  return { ...fields, ...(row.skills_root ? { [row.kind === 'skill' ? 'skillsRoot' : 'pluginsRoot']: row.skills_root } : {}), sourceType: 'repository', gitProvider: row.git_provider, repoUrl: row.repo_url, defaultBranch: row.default_branch }
}

function itemFields(row: ItemRow): CreateMarketItemInput {
  return {
    sourceCode: row.source_code, kind: row.kind, title: row.title, summary: row.summary, iconUrl: row.icon_url,
    authorName: row.author_name, authorAvatarUrl: row.author_avatar_url, category: row.category, tags: row.tags,
    repoPath: row.repo_path, repoPathType: row.repo_path_type, repoRefType: row.repo_ref_type, repoRef: row.repo_ref,
    status: row.status,
  }
}

function packageCode(row: ItemRow) {
  return row.kind === 'skill' ? row.skill_code : row.plugin_code
}

// A metadata-only edit does not advance the synchronized package version.
function cardRevision(row: ItemRow, defaultBranch: string) {
  return createHash('sha256').update(JSON.stringify([
    String(row.id), row.updated_at, itemFields(row), packageCode(row), row.sync_managed,
    row.version_number, row.market_commit, row.metadata_overrides, row.published_at,
    ...(!row.sync_managed && row.repo_ref === null ? [defaultBranch] : []),
  ])).digest('hex')
}

function item(row: ItemRow, origin: RepoFields & { name: string }): MarketItem {
  const fields = itemFields(row)
  return { ...fields, revision: cardRevision(row, origin.default_branch), ...(row.sync_managed?{syncManaged:true,version:row.version_number!}:{}), skillCode: row.skill_code,
    ...(row.kind === 'plugin' ? { pluginCode: row.plugin_code } : {}), id: String(row.id), sourceName: origin.name, publishedAt: row.published_at?.toISOString() ?? null,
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

async function sourceRow(tx: Transaction, code: string, lock: 'read' | 'write'): Promise<StoredSource> {
  const [row] = await tx.rows<StoredSource>(`
    SELECT ${sourceFields}, git_credential_ciphertext FROM market_sources WHERE source_code = $1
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
  const { kind } = storage(tx)
  const [row] = await tx.rows<ItemRow>(`SELECT * FROM market_items
    WHERE id = CAST($1 AS BIGINT) AND kind = $2 AND source_type = 'repository' AND status = 'published' FOR UPDATE`, [id, kind])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  const origin = await sourceRow(tx, row.source_code, 'read')
  if (origin.kind !== kind || origin.source_type !== 'repository' || !origin.enabled) throw new StoreError('NOT_FOUND', 404)
  return { item: item(row, origin), source: source(origin) }
}

async function protectInstalledDirectory(tx: Transaction, previous: ItemRow, input: CreateMarketItemInput, code: string | null) {
  const sameDirectory = previous.kind === 'skill'
    ? repositorySkillDirectory({ repoPath: previous.repo_path, repoPathType: previous.repo_path_type }) === repositorySkillDirectory(input)
    : previous.repo_path === input.repoPath && previous.repo_path_type === input.repoPathType
  if (packageCode(previous) === code && previous.source_code === input.sourceCode && sameDirectory) return
  await guardCardReferences(tx, previous, 'edit')
}

// Install and refresh hold the same catalog and card locks when staging snapshots.
async function guardCardReferences(tx: Transaction, card: ItemRow, action: 'edit' | 'delete') {
  const references = await cardReferences(packageTransaction(tx, card.kind), [card], action)
  if (references(card).blocker) {
    throw new StoreError(action === 'edit' ? 'MARKET_SKILL_DIRECTORY_INSTALLED' : 'MARKET_ITEM_IN_USE', 409)
  }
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

function validateSyncSource(input: AdminCreateMarketSourceInput) {
  if (input.sourceCode === 'mine' || (input.skillsRoot !== undefined && (input.kind !== 'skill' || input.sourceType !== 'repository'))
    || (input.pluginsRoot !== undefined && (input.kind !== 'plugin' || input.sourceType !== 'repository'))) {
    throw new StoreError('INVALID_INPUT',400)
  }
}

function sourceRepositoryUrl(input: AdminCreateMarketSourceInput) {
  return input.sourceType === 'repository' ? canonicalRepositoryUrl(input.gitProvider, input.repoUrl, input.defaultBranch)
    : officialRepositoryUrl(input.gitProvider, input.repoUrl)
}

function priorRepositoryUrl(previous: SourceRow): string | null {
  if (previous.source_type === 'repository') return previous.repo_url
  if (!previous.git_provider || !previous.repo_url) return null
  try {
    return officialRepositoryUrl(previous.git_provider, previous.repo_url)
  } catch (error) {
    // Earlier display-only entries could point to subdirectories. They cannot be used as Git remotes.
    if (error instanceof ServiceError && error.code === 'INVALID_INPUT') return null
    throw error
  }
}

export async function requirePlatformAdmin(tx: Transaction, actor: Actor) {
  const [admin] = await tx.rows("SELECT 1 FROM users WHERE user_id = $1 AND active AND platform_role = 'admin' FOR SHARE",
    [actor.userId])
  if (!admin) throw new StoreError('FORBIDDEN', 403)
}

function sourceCredential(input: AdminCreateMarketSourceInput, url: string, previous?: StoredSource): string | null {
  if (input.sourceType !== 'official') {
    if ('credential' in input) throw new StoreError('INVALID_INPUT', 400)
    return null
  }
  if (input.credential) {
    const binding = { sourceCode: input.sourceCode, kind: input.kind, gitProvider: input.gitProvider, repoUrl: url }
    return sealMarketCredential(binding, input.credential)
  }
  if (previous?.source_type !== 'official' || previous.kind !== input.kind
    || previous.git_provider !== input.gitProvider || priorRepositoryUrl(previous) !== url) {
    throw new StoreError('MARKET_GIT_CREDENTIAL_REQUIRED', 409)
  }
  // Preserve imported, unconfigured entries when editing only their metadata.
  return previous.git_credential_ciphertext
}

function sourceStatus(row: SourceRow, configured: boolean): MarketSource {
  const value = source(row)
  return value.sourceType === 'official' ? { ...value, credentialConfigured: configured } : value
}

async function sourceInUse(tx: Transaction, previous: SourceRow): Promise<boolean> {
  const [card] = await tx.rows('SELECT 1 FROM market_items WHERE source_code = $1 LIMIT 1', [previous.source_code])
  return !!card || (previous.source_type === 'official' && await managedSourceInUse(tx, previous.kind))
}

async function managedSourceInUse(tx: Transaction, kind: MarketKind): Promise<boolean> {
  // Versions and releases reference their managed package, including archived packages.
  if ((await tx.rows(`SELECT 1 FROM managed_packages WHERE package_kind = $1 LIMIT 1`, [kind])).length) return true
  // All projections, including external snapshots and retiring paths, use this binding.
  if ((await tx.rows(`SELECT 1 FROM managed_package_installations WHERE package_kind=$1
    AND (scope_type <> 'system' OR installation_metadata IS NOT NULL) LIMIT 1`, [kind])).length) return true
  return (await tx.rows(`SELECT 1 FROM package_install_git_operations
    WHERE package_kind=$1 AND status='pending' LIMIT 1`, [kind])).length > 0
}

type ListedSource = SourceRow & {
  git_credential_ciphertext?: string | null
  skill_count?: string | number
  published_count?: string | number
  syncing?: number
}

function adminSource(row: ListedSource): MarketSource {
  const ciphertext = row.git_credential_ciphertext
  const value = sourceStatus(row, !!ciphertext)
  if (value.sourceType !== 'official' || value.kind !== 'plugin' || !ciphertext) return value
  const { sourceCode, kind, gitProvider, repoUrl } = value
  if (!gitProvider || !repoUrl) return value
  try {
    const { username } = openMarketCredential({ sourceCode, kind, gitProvider, repoUrl }, ciphertext)
    return { ...value, gitUsername: username }
  } catch (error) {
    // Keep the directory available so an administrator can replace unreadable credentials.
    if (error instanceof ServiceError && ['MARKET_GIT_KEY_UNAVAILABLE', 'MARKET_GIT_CREDENTIAL_INVALID'].includes(error.code)) {
      return value
    }
    throw error
  }
}

// Advisory only. deleteSource checks live tasks and references again under its write lock.
function deletionBlocker(row: ListedSource): MarketSource['deletionBlocker'] {
  if (row.source_type === 'official') return 'official'
  if (Number(row.syncing)) return 'sync'
  if (Number(row.skill_count)) return 'cards'
  if (row.last_market_commit) return 'history'
  return null
}

export type LoadMarketSkillCode = (origin: RepositoryMarketSource, input: CreateMarketItemInput) => Promise<string>

type LockedItem = ItemRow & Pick<RepoFields, 'default_branch'>

async function lockedItem(tx: Transaction, id: string, kind?: MarketKind) {
  const [row] = await tx.rows<LockedItem>(`SELECT i.*, s.default_branch ${marketJoin}
    WHERE i.id = CAST($1 AS BIGINT) FOR UPDATE`, [id])
  if (!row || (kind && row.kind !== kind)) throw new StoreError('NOT_FOUND', 404)
  return row
}

function reviewedChanges(previous: LockedItem, change: MarketItemPatch) {
  if (change.status === 'unlisted') {
    assertReviewedCard(previous, change.expected)
    if (previous.status !== 'published') throw new StoreError('MARKET_ITEM_CHANGED', 409)
    return { status: change.status }
  }
  const { expectedRevision, ...patch } = change
  if (expectedRevision !== cardRevision(previous, previous.default_branch)) throw new StoreError('MARKET_ITEM_CHANGED', 409)
  return patch
}

function editedItem(previous: LockedItem, change: MarketItemPatch) {
  const patch = reviewedChanges(previous, change)
  const parsed = createMarketItemSchema.safeParse({ ...itemFields(previous), ...patch })
  if (!parsed.success) throw new StoreError('INVALID_INPUT', 400)
  const input = parsed.data
  const publishedAt = previous.published_at ?? (input.status === 'published' ? new Date() : null)
  if ((input.status === 'draft') !== (publishedAt === null)) throw new StoreError('INVALID_INPUT', 400)
  return { previous, input, publishedAt }
}

function assertReviewedCard(row: ItemRow, expected: ReviewedMarketCard) {
  const code = 'pluginCode' in expected ? expected.pluginCode : expected.skillCode
  const versionChanged = (row.sync_managed ? row.version_number : null) !== expected.expectedVersion
  if (('pluginCode' in expected) !== (row.kind === 'plugin') || versionChanged || changedLocation(row, expected) || packageCode(row) !== code
    || row.status !== expected.status || row.title !== expected.title) {
    throw new StoreError('MARKET_ITEM_CHANGED', 409)
  }
}

function changedLocation(previous: ItemRow, input: Pick<CreateMarketItemInput, 'sourceCode' | 'repoPath' | 'repoPathType' | 'repoRefType' | 'repoRef'>) {
  return previous.source_code !== input.sourceCode || previous.repo_path !== input.repoPath
    || previous.repo_path_type !== input.repoPathType || previous.repo_ref_type !== input.repoRefType
    || previous.repo_ref !== input.repoRef
}

// Recheck the binding under the catalog lock after the public Git request has completed.
async function checkedOrigin(tx: Transaction, input: CreateMarketItemInput, prepared: RepositoryRow, code: string | null, previous?: ItemRow) {
  const current = await itemSource(tx, input)
  if (current.repo_url !== prepared.repo_url || current.git_provider !== prepared.git_provider
    || current.default_branch !== prepared.default_branch) throw new StoreError('MARKET_ITEM_CHANGED', 409)
  if (code !== null) {
    if (input.status === 'published') {
      const [excluded] = await tx.rows(`SELECT 1 FROM market_source_item_exclusions e
        JOIN market_sources s ON s.id = e.source_id WHERE s.source_code = $1 AND e.skill_code = $2`, [input.sourceCode, code])
      if (excluded) throw new StoreError('MARKET_SKILL_EXCLUDED', 409)
    }
    // Legacy collisions must still allow withdrawal and moving a card to an unoccupied path.
    const directory = packageDirectory(input)
    const entry = input.kind === 'plugin' ? '.codex-plugin/plugin.json' : 'SKILL.md'
    const alias = input.repoPathType === 'file' ? directory : [directory, entry].filter(Boolean).join('/')
    const checkAlias = !previous || changedLocation(previous, input) || (previous.status !== 'published' && input.status === 'published')
    const conflicts = await tx.rows<{ repo_path: string }>(`SELECT repo_path FROM market_items
      WHERE source_code = $1 AND kind = $5 AND (repo_path = $2 OR ${packageKinds[input.kind].marketCode} = $3
        OR (repo_path = $6 AND repo_path_type = $7)) AND id <> CAST($4 AS BIGINT) FOR UPDATE`,
    [input.sourceCode, input.repoPath, code, previous?.id ?? '0', input.kind,
      checkAlias ? alias : null, input.repoPathType === 'file' ? 'directory' : 'file'])
    if (conflicts.some(row => row.repo_path === input.repoPath || (checkAlias && row.repo_path === alias))) {
      throw new StoreError('MARKET_ITEM_CONFLICT', 409)
    }
    if (conflicts.length) throw new StoreError(input.kind === 'plugin' ? 'MARKET_PLUGIN_CODE_CONFLICT' : 'MARKET_SKILL_CODE_CONFLICT', 409)
  }
  return current
}

export class MarketQueries implements MarketplaceRepository {
  readonly sourceSync: MarketSourceSync
  readonly skillInstallations: RepositorySkillInstallationQueries
  readonly pluginInstallations: RepositorySkillInstallationQueries

  constructor(private readonly database: Database, installedSync?: SkillInstallSync,
    private readonly loadSkillCode: LoadMarketSkillCode = fetchRepositorySkillCode, syncOptions?: MarketSyncOptions, pluginSync?: SkillInstallSync) {
    this.sourceSync = new MarketSourceSync(database,syncOptions)
    this.skillInstallations = new RepositorySkillInstallationQueries(database, publishedSkill, installedSync)
    this.pluginInstallations = new RepositorySkillInstallationQueries(database, publishedSkill, pluginSync, 'plugin')
  }

  installationKind(actor: Actor, reference: string) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const id = await requireMarketItemId(tx, reference)
      const [row] = await tx.rows<{ kind: MarketKind }>('SELECT kind FROM market_items WHERE id=CAST($1 AS BIGINT)', [id])
      if (!row) throw new StoreError('NOT_FOUND', 404)
      return row.kind
    })
  }

  sources(actor: Actor, kind: MarketKind | undefined, includeDisabled = false, includeCredentialStatus = false): Promise<MarketSource[]> {
    return this.database.transaction(async tx => {
      if (includeCredentialStatus) await requirePlatformAdmin(tx, actor)
      else await checkAccess(tx, actor, null)
      const cards = 'FROM market_items i WHERE i.source_code=market_sources.source_code AND i.kind=market_sources.kind'
      const status = includeCredentialStatus ? `,
        (SELECT count(*) ${cards}) AS skill_count,
        (SELECT count(*) ${cards} AND i.status='published') AS published_count,
        CASE WHEN EXISTS (SELECT 1 FROM market_source_sync_tasks t WHERE t.source_code=market_sources.source_code
          AND t.status IN ('pending','running')) THEN 1 ELSE 0 END AS syncing,
        git_credential_ciphertext` : ''
      const rows = await tx.rows<ListedSource>(`
        SELECT ${sourceFields}${status} FROM market_sources WHERE ($1::text IS NULL OR kind = $1) AND ($2::boolean OR enabled)
        ORDER BY sort_order, source_code
      `, [kind ?? null, includeDisabled])
      if (!includeCredentialStatus) return rows.map(row => source(row))
      return rows.map(row => {
        const value = adminSource(row)
        return {
          ...value, skillCount: Number(row.skill_count), publishedCount: Number(row.published_count),
          deletionBlocker: deletionBlocker(row),
          ...(value.sourceType === 'repository' && {
            syncStatus: row.sync_status, lastSyncedAt: row.last_synced_at?.toISOString() ?? null,
          }),
        }
      })
    })
  }

  officialCredential(actor: Actor, binding: OfficialSourceBinding): Promise<MarketGitCredential> {
    return this.database.transaction(async tx => {
      await requirePlatformAdmin(tx, actor)
      const row = await sourceRow(tx, binding.sourceCode, 'read')
      if (row.source_type !== 'official' || row.kind !== binding.kind || row.git_provider !== binding.gitProvider
        || priorRepositoryUrl(row) !== officialRepositoryUrl(binding.gitProvider, binding.repoUrl)) {
        throw new StoreError('MARKET_GIT_CREDENTIAL_REQUIRED', 409)
      }
      return openMarketCredential(binding, row.git_credential_ciphertext)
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

  skillCatalog(actor: Actor, query: SkillCatalogQuery, kind: MarketKind = 'skill'): Promise<SkillMarketItems> {
    const { join, predicate, extra } = catalogQuery(kind)
    const cursor = cursorKey(query.cursor)
    const base = [query.sourceCode ?? null, query.q ?? null]
    const category = query.category ? comparableName(query.category) : null
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const filter = `WHERE ${predicate} AND ${skillCatalogSearch(tx.engine)}`
      const paging = cursorPage(cursor, 'i.published_at', 4)
      const pageArgs = [...base, category, ...paging.values]
      const rows = await tx.rows<CatalogRow & { cursor_id: number | string }>(`
        SELECT ${listedFields}, u.display_name AS owner_name, v.icon${extra}, c.name AS category_name,
          COALESCE(r.version_number,i.version_number) AS version_number, COALESCE(r.market_commit,i.market_commit) AS market_commit, r.category_id, r.published_at AS release_published_at,
          ${paging.identity} AS cursor_id
        ${join} ${paging.join} ${filter} AND ($3::text IS NULL OR ${catalogCategoryKey} = $3)
        ${paging.filter} ORDER BY i.published_at DESC, ${paging.identity} DESC LIMIT $${pageArgs.length + 1}
      `, [...pageArgs, query.limit + 1])
      const categories = await tx.rows<{ category: string }>(`SELECT MIN(${catalogCategory}) AS category
        ${join} ${filter} AND ${catalogCategoryKey} IS NOT NULL GROUP BY ${catalogCategoryKey} ORDER BY category`, base)
      const page = rows.slice(0, query.limit)
      const last = page.at(-1)
      return { items: await catalogCards(packageTransaction(tx, kind), actor, page, kind), categories: categories.map(row => row.category),
        nextCursor: rows.length > query.limit && last ? encodeCursor(last.published_at, last.cursor_id) : null }
    })
  }

  skillItemsPage(actor: Actor, query: SkillMarketPageQuery, kind: MarketKind = 'skill'): Promise<MarketItemPage> {
    const { values } = marketItemFilters({ ...query, kind }, true)
    const offset = (query.page - 1) * query.limit
    return this.database.transaction(async tx => {
      await requirePlatformAdmin(tx, actor)
      // Rank identifiers only, then load full records for the selected page. The
      // count, clamped offset and records all come from one statement snapshot.
      const rows = await tx.rows<NumberedItemRow>(`
        SELECT ${listedFields}, selected.total, selected.page_start,
          CASE WHEN EXISTS (SELECT 1 FROM market_source_sync_tasks t WHERE t.source_code = i.source_code
            AND t.status IN ('pending','running')) THEN 1 ELSE 0 END AS syncing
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
      const cards = rows.flatMap(row => row.id === null ? [] : [row])
      const references = cards.length ? await cardReferences(packageTransaction(tx, kind), cards, 'delete') : undefined
      const items = cards.map<MarketItem>(row => {
        const card = item(row, row)
        if (!references) return card
        const { installationCount, blocker: deletionBlocker } = references(row)
        return { ...card, installationCount, deletionBlocker }
      })
      return { items, total: Number(first.total), page: Number(first.page_start) / query.limit + 1 }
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
      if (input.sourceType === 'official') await requirePlatformAdmin(tx, actor)
      else await checkAccess(tx, actor, null)
      await validateSourceKind(tx, input.kind)
      validateSyncSource(input)
      const url = sourceRepositoryUrl(input)
      const ciphertext = sourceCredential(input, url)
      await tx.run(`
        INSERT INTO market_sources (source_code, name, git_provider, repo_url, default_branch, enabled, sort_order, kind, source_type,
          git_credential_ciphertext, skills_root) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,$11)
      `, [input.sourceCode, input.name, input.gitProvider, url, input.defaultBranch,
        input.enabled, input.sortOrder, input.kind, input.sourceType, ciphertext, input.pluginsRoot ?? input.skillsRoot ?? ''])
      return sourceStatus(await sourceRow(tx, input.sourceCode, 'read'), !!ciphertext)
    }))
  }

  updateSource(actor: Actor, code: string, patch: AdminUpdateMarketSourceInput, scope?: MarketKind | 'allSources'): Promise<MarketSource> {
    return write('MARKET_SOURCE_CONFLICT', () => this.database.transaction(async tx => {
      if (scope === 'allSources') await requirePlatformAdmin(tx, actor)
      else await checkAccess(tx, actor, null)
      // Match installation planning's lock order before checking or changing the target repository.
      if (patch.kind || patch.sourceType || patch.gitProvider !== undefined || patch.repoUrl !== undefined) await lockInstallCatalog(tx)
      const previous = await sourceRow(tx, code, 'write')
      if (scope && scope !== 'allSources') {
        if (previous.kind !== scope) throw new StoreError('NOT_FOUND', 404)
        if (patch.kind !== undefined && patch.kind !== scope) throw new StoreError('FORBIDDEN', 403)
      }
      if (scope !== 'allSources' && (previous.source_type === 'official' || patch.sourceType === 'official')) {
        throw new StoreError('MARKET_SOURCE_OFFICIAL', 409)
      }
      const resetRoot = (patch.kind !== undefined && patch.kind !== previous.kind) || patch.sourceType === 'official'
      const fields = { ...source(previous), ...(resetRoot ? { skillsRoot: undefined, pluginsRoot: undefined } : {}), ...patch }
      const parsed = adminCreateMarketSourceSchema.safeParse(fields)
      if (!parsed.success) throw new StoreError('INVALID_INPUT', 400)
      const input = parsed.data
      validateSyncSource(input)
      const url = sourceRepositoryUrl(input)
      const kindChanged = input.kind !== previous.kind
      if (kindChanged) await validateSourceKind(tx, input.kind)
      const typeChanged = input.sourceType !== previous.source_type
      const prior = priorRepositoryUrl(previous)
      const repoChanged = prior !== null && (previous.git_provider !== input.gitProvider || prior !== url)
      const visibilityOnly = patch.enabled !== undefined && Object.keys(patch).length === 1
      if (previous.source_type === 'repository' && !visibilityOnly) await assertNoSync(tx, code)
      if ((kindChanged || typeChanged || repoChanged)
        && (previous.last_market_commit || previous.last_synced_at || await sourceInUse(tx, previous))) {
        throw new StoreError(typeChanged ? 'MARKET_SOURCE_IN_USE' : kindChanged ? 'MARKET_SOURCE_KIND_LOCKED' : 'MARKET_SOURCE_REPOSITORY_LOCKED', 409)
      }
      const ciphertext = sourceCredential(input, url, previous)
      await tx.run(`
        UPDATE market_sources SET name = $2, git_provider = $3, repo_url = $4, default_branch = $5,
          enabled = $6, sort_order = $7, kind = $8, source_type = $9, git_credential_ciphertext = $10, skills_root=$11 WHERE source_code = $1
      `, [code, input.name, input.gitProvider, url, input.defaultBranch, input.enabled, input.sortOrder, input.kind, input.sourceType, ciphertext, input.pluginsRoot ?? input.skillsRoot ?? ''])
      return sourceStatus(await sourceRow(tx, code, 'read'), !!ciphertext)
    }))
  }

  deleteSource(actor: Actor, code: string): Promise<string> {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      await lockInstallCatalog(tx)
      const previous = await sourceRow(tx, code, 'write')
      if (previous.source_type === 'official') throw new StoreError('MARKET_OFFICIAL_SOURCE_DELETE_FORBIDDEN', 409)
      await assertNoSync(tx, code)
      if (previous.last_market_commit || await sourceInUse(tx, previous)) throw new StoreError('MARKET_SOURCE_IN_USE', 409)
      await tx.run('DELETE FROM market_sources WHERE source_code = $1', [code])
      return code
    })
  }

  async createItem(actor: Actor, input: CreateMarketItemInput, requireActiveSession?: () => Promise<void>): Promise<MarketItem> {
    const prepared = await this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      if (input.status === 'unlisted') throw new StoreError('INVALID_INPUT', 400)
      return itemSource(tx, input)
    })
    const code = normalizeSkillCode(await this.loadSkillCode(source(prepared), input))
    await requireActiveSession?.()
    return write('MARKET_ITEM_CONFLICT', () => this.database.transaction(async tx => {
      await lockInstallCatalog(tx)
      await checkAccess(tx, actor, null)
      await assertNoSync(tx,input.sourceCode)
      const origin = await checkedOrigin(tx, input, prepared, code)
      const id = await insertWithIdentity(tx, `
        INSERT INTO market_items (kind, source_code, title, summary, icon_url, author_name,
          author_avatar_url, category, category_key, tags, repo_path, repo_path_type, repo_ref_type, repo_ref, status, published_at, ${packageKinds[input.kind].marketCode})
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
      `, [input.kind, ...itemValues(input), input.status === 'published' ? new Date() : null, code])
      if (!id) throw new Error('New market item did not return its ID')
      const [row] = await tx.rows<ItemRow>('SELECT * FROM market_items WHERE id = CAST($1 AS BIGINT)', [id])
      return item(row!, origin)
    }))
  }

  deleteItem(actor: Actor, id: string, expected: ReviewedMarketCard): Promise<string> {
    return this.database.transaction(async tx => {
      await lockInstallCatalog(tx)
      await requirePlatformAdmin(tx, actor)
      if (!marketItemIdSchema.safeParse(id).success) throw new StoreError('INVALID_INPUT', 400)
      const row = await lockedItem(tx, id, 'pluginCode' in expected ? 'plugin' : 'skill')
      if (row.status === 'published') throw new StoreError('MARKET_ITEM_PUBLISHED', 409)
      const code = packageCode(row)
      assertReviewedCard(row, expected)
      await assertNoSync(tx,row.source_code)
      await guardCardReferences(tx, row, 'delete')
      if (row.sync_managed && code) {
        const origin = await syncSource(tx,row.source_code)
        await addExclusion(tx,origin.id,code,'管理员删除')
      }
      // The legacy UUID mapping cascades only after the corresponding queue keys have been checked.
      await tx.run('DELETE FROM market_items WHERE id = CAST($1 AS BIGINT)', [id])
      return id
    })
  }

  async updateItem(actor: Actor, reference: string, change: MarketItemPatch, requiredKind?: MarketKind,
    requireActiveSession?: () => Promise<void>): Promise<MarketItem> {
    const { id, input, previous, publishedAt, prepared } = await this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const id = await requireMarketItemId(tx, reference)
      const edit = editedItem(await lockedItem(tx, id, requiredKind), change)
      return { id, ...edit, prepared: await itemSource(tx, edit.input) }
    })
    if (previous.sync_managed && changedLocation(previous,input)) throw new StoreError('MARKET_SKILL_SYNC_MANAGED',409)
    const reload = !previous.sync_managed && (changedLocation(previous, input) || change.status === 'published')
    const code = reload ? normalizeSkillCode(await this.loadSkillCode(source(prepared), input)) : packageCode(previous)
    await requireActiveSession?.()
    return write('MARKET_ITEM_CONFLICT', () => this.database.transaction(async tx => {
      await lockInstallCatalog(tx)
      await checkAccess(tx, actor, null)
      const current = await lockedItem(tx, id, requiredKind)
      if (cardRevision(current, current.default_branch) !== cardRevision(previous, previous.default_branch)) {
        throw new StoreError('MARKET_ITEM_CHANGED', 409)
      }
      await assertNoSync(tx,input.sourceCode)
      if (previous.source_code!==input.sourceCode) await assertNoSync(tx,previous.source_code)
      const origin = await checkedOrigin(tx, input, prepared, code, previous)
      await protectInstalledDirectory(tx, previous, input, code)
      const overrides = {...previous.metadata_overrides,
        ...(previous.title!==input.title?{title:true}:{}), ...(previous.summary!==input.summary?{summary:true}:{}),
        ...(previous.author_name!==input.authorName?{authorName:true}:{})}
      await tx.run(`
        UPDATE market_items SET source_code = $2, title = $3, summary = $4, icon_url = $5, author_name = $6,
          author_avatar_url = $7, category = $8, category_key = $9, tags = $10, repo_path = $11, repo_path_type = $12,
          repo_ref_type = $13, repo_ref = $14, status = $15, published_at = $16, ${packageKinds[input.kind].marketCode} = $17,
          metadata_overrides=$18::jsonb,unlisted_reason=CASE WHEN $19 THEN $20 ELSE unlisted_reason END
        WHERE id = CAST($1 AS BIGINT)
      `, [id, ...itemValues(input), publishedAt, code,JSON.stringify(overrides),previous.status!==input.status,input.status==='unlisted'?'manual':null])
      const [row] = await tx.rows<ItemRow>('SELECT * FROM market_items WHERE id = CAST($1 AS BIGINT)', [id])
      return item(row!, origin)
    }))
  }
}
