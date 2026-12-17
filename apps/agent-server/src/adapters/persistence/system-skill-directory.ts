import { adminSystemSkillPageSchema, systemSkillCandidateSchema, systemSkillMetadataSchema,
  type AdminSystemSkill, type SystemSkillCandidate } from '@agent-server/protocol'
import type { Transaction } from './database.js'

export type SystemSkillQuery = {
  view: 'installed' | 'market'
  keyword: string
  sourceCode?: string
  status: 'all' | 'available' | 'installed' | 'upgrade'
  page: number
  pageSize: number
  itemIds?: string[]
}

type Card = {
  item_id: number | string
  skill_code: string
  source_code: string
  source_name: string
  source_type: 'official' | 'repository'
  title: string
  summary: string
  version_number: number
  market_commit: string
  skill_id: string | number | null
  content_hash: string | null
}
type PageRow = Card & {
  row_id: string | number | null
  row_code: string
  installation_metadata: unknown
  installed_at: Date
  installed_by: string
  total: number | string
}

// Only synchronized repositories and actual official releases supply immutable files.
// The list and the write-side recheck must agree, including when a source is disabled.
const cards = `
  SELECT i.id AS item_id, i.skill_code, i.source_code, s.name AS source_name, i.source_type,
    i.title, i.summary, i.skill_id, i.content_hash, i.published_at,
    COALESCE(r.version_number, i.version_number) AS version_number,
    COALESCE(r.market_commit, i.market_commit) AS market_commit
  FROM market_items i JOIN market_sources s ON s.source_code=i.source_code
  LEFT JOIN managed_skill_market_publications r ON r.skill_id=i.skill_id AND r.request_id=i.request_id
  LEFT JOIN managed_skills m ON m.id=i.skill_id
  WHERE i.kind='skill' AND i.status='published' AND s.enabled AND (
    (i.source_type='official' AND r.skill_id IS NOT NULL AND m.archived_at IS NULL)
    OR (i.source_type='repository' AND i.sync_managed AND i.version_number IS NOT NULL
      AND i.market_commit IS NOT NULL AND i.content_hash IS NOT NULL)
  )`

function candidate(row: Card) {
  return systemSkillCandidateSchema.parse({
    itemId: String(row.item_id), sourceCode: row.source_code, sourceName: row.source_name,
    sourceType: row.source_type, title: row.title, summary: row.summary,
    version: row.version_number, commit: row.market_commit,
  })
}

export async function systemSkillCandidate(tx: Transaction, itemId: string, lock: boolean): Promise<{
  skillCode: string; candidate: SystemSkillCandidate; skillId?: string; contentHash?: string
} | undefined> {
  const clause = tx.engine === 'postgres' ? 'FOR UPDATE OF i, s' : 'FOR UPDATE'
  const [row] = await tx.rows<Card>(`${cards} AND i.id=CAST($1 AS BIGINT) ${lock ? clause : ''}`, [itemId])
  if (!row) return
  const pin = row.source_type === 'official' ? { skillId: String(row.skill_id) } : { contentHash: row.content_hash! }
  return { skillCode: row.skill_code, candidate: candidate(row), ...pin }
}

function pins(tx: Transaction) {
  const key = tx.engine === 'postgres' ? '' : '$.'
  const number = tx.engine === 'mysql' ? 'SIGNED' : 'BIGINT'
  return `SELECT p.id, p.skill_code, p.installed_at, p.installation_metadata,
      COALESCE(NULLIF(u.display_name,''), u.username, p.updated_by_user_id) AS installed_by,
      CAST(p.installation_metadata ->> '${key}itemId' AS ${number}) AS pin_id,
      CAST(p.installation_metadata ->> '${key}version' AS ${number}) AS pin_version,
      p.installation_metadata ->> '${key}sourceCode' AS pin_source,
      p.installation_metadata ->> '${key}title' AS pin_title
    FROM managed_skill_installations p LEFT JOIN users u ON u.user_id=p.updated_by_user_id
    WHERE p.scope_type='system' AND p.installation_metadata ->> '${key}revision' IS NOT NULL`
}

function view(row: PageRow): AdminSystemSkill {
  const fields = { skillCode: row.row_code, candidate: row.item_id == null ? null : candidate(row) }
  if (!row.installation_metadata) return { ...fields, installed: null }
  const { skillId: _id, contentHash: _hash, ...pin } = systemSkillMetadataSchema.parse(row.installation_metadata)
  return { ...fields, installed: { ...pin, installedBy: row.installed_by, installedAt: row.installed_at.toISOString() } }
}

const columns = 'c.*, p.installed_at, p.installed_by, p.installation_metadata'

// Status lookup augments the existing admin page, including draft and unlisted rows.
async function pageStatus(tx: Transaction, itemIds: string[]) {
  if (!itemIds.length) return { items: [], total: 0 }
  const targets = itemIds.map((_, i) => `CAST($${i + 1} AS BIGINT)`).join(',')
  const rows = await tx.rows<PageRow>(`SELECT * FROM (WITH candidates AS (${cards}), pins AS (${pins(tx)})
    SELECT i.id AS row_id, i.skill_code AS row_code, ${columns}
    FROM market_items i LEFT JOIN candidates c ON c.item_id=i.id LEFT JOIN pins p ON p.skill_code=i.skill_code
    WHERE i.kind='skill' AND i.id IN (${targets})) AS status_page`, itemIds)
  const index = new Map(rows.map(row => [String(row.row_id), view(row)]))
  const items = itemIds.flatMap(id => index.get(id) ?? [])
  return adminSystemSkillPageSchema.parse({ items, total: items.length })
}

function statusFilter({ view, status }: SystemSkillQuery) {
  if (status === 'upgrade') return 'p.pin_id=c.item_id AND c.version_number>p.pin_version'
  if (status === 'available') return '(p.pin_id IS NULL OR p.pin_id<>c.item_id)'
  if (status === 'installed' && view === 'market') return 'p.pin_id=c.item_id'
  return 'TRUE'
}

export async function systemSkillDirectory(tx: Transaction, query: SystemSkillQuery) {
  if (query.itemIds) return pageStatus(tx, query.itemIds)
  const installed = query.view === 'installed'
  const base = installed ? 'pins p LEFT JOIN candidates c ON c.item_id=p.pin_id AND c.skill_code=p.skill_code'
    : 'candidates c LEFT JOIN pins p ON p.skill_code=c.skill_code'
  const identity = installed ? 'p.id AS row_id, p.skill_code AS row_code' : 'c.item_id AS row_id, c.skill_code AS row_code'
  const source = installed ? 'p.pin_source' : 'c.source_code'
  const title = installed ? 'p.pin_title' : 'c.title'
  const order = installed ? 'installed_at DESC, row_id DESC' : 'published_at DESC, row_id DESC'
  const rows = await tx.rows<PageRow>(`SELECT * FROM (
    WITH candidates AS (${cards}), pins AS (${pins(tx)}), filtered AS (
      SELECT ${identity}, ${columns} FROM ${base}
      WHERE ($1::text IS NULL OR ${source}=$1) AND ${statusFilter(query)}
        AND ($2::text IS NULL OR strpos(lower(${title}), lower($2))>0
          OR strpos(lower(${installed ? 'p' : 'c'}.skill_code), lower($2))>0)
    ), selected AS (
      SELECT * FROM filtered ORDER BY ${order} LIMIT $3 OFFSET $4
    )
    SELECT selected.*, totals.total FROM (SELECT COUNT(*) AS total FROM filtered) AS totals
    LEFT JOIN selected ON TRUE) AS directory_page ORDER BY ${order}
  `, [query.sourceCode ?? null, query.keyword || null, query.pageSize, (query.page - 1) * query.pageSize])
  const items = rows.flatMap(row => row.row_id == null ? [] : [view(row)])
  return adminSystemSkillPageSchema.parse({ items, total: Number(rows[0]!.total) })
}
