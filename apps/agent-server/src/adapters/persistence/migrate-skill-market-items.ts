import { createHash } from 'node:crypto'
import { marketItemAddedConstraints, marketSourceItemIdentity, schemaTablesV50, sqliteMarketItemSchemaStatements } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'
import { ensureAllOfficialMarketSources } from './official-market-sources.js'

export const legacySkillListings = 'managed_skill_market_listing_states'
export const frozenSkillListings = 'skill_market_listings_v50_backup'
type Field = { table_name: string; column_name: string }

async function rebuildSqliteItems(tx: Transaction) {
  const columns = schemaTablesV50.find(table => table.name === 'market_items')!.columns.map(column => column.name).join(', ')
  await tx.exec('CREATE TEMP TABLE market_items_v50_copy AS SELECT * FROM market_items')
  await tx.exec('PRAGMA defer_foreign_keys = ON')
  await tx.exec('DROP TABLE market_items')
  for (const sql of sqliteMarketItemSchemaStatements()) await tx.exec(sql)
  await tx.exec(`INSERT INTO market_items (${columns}) SELECT ${columns} FROM market_items_v50_copy`)
  await tx.exec('DROP TABLE market_items_v50_copy')
  if ((await tx.rows('PRAGMA foreign_key_check')).length) throw new Error('Invalid foreign key after rebuilding market items')
  await tx.exec('PRAGMA defer_foreign_keys = OFF')
}

async function upgradeMarketItems(tx: Transaction, engine: Engine, fields: Field[]) {
  if (engine === 'mysql') {
    // Each MySQL DDL statement is an independent implicit commit.
    const [existing] = await tx.rows(`SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE()
      AND table_name = 'market_sources' AND index_name = 'market_source_item_identity'`)
    if (!existing) await tx.exec(marketSourceItemIdentity)
    if (!fields.some(field => field.table_name === 'market_items' && field.column_name === 'source_type')) {
      await tx.exec(`ALTER TABLE market_items
        ADD COLUMN source_type VARCHAR(16) NOT NULL DEFAULT 'repository',
        ADD COLUMN skill_id VARCHAR(64) NULL, ADD COLUMN request_id VARCHAR(128) NULL,
        DROP CHECK market_items_repo_path_check,
        MODIFY COLUMN repo_path VARBINARY(1024) NULL DEFAULT '',
        MODIFY COLUMN repo_path_type VARCHAR(16) NULL DEFAULT 'directory',
        ${marketItemAddedConstraints.join(', ')}`)
    }
    // With FK checks enabled, MySQL may use COPY, which forbids dropping and adding
    // foreign keys in one ALTER. The stronger FK is already enforced at this checkpoint.
    const [oldKey] = await tx.rows(`SELECT 1 FROM information_schema.table_constraints WHERE constraint_schema = DATABASE()
      AND table_name = 'market_items' AND constraint_name = 'market_items_source_fkey'`)
    if (oldKey) await tx.exec('ALTER TABLE market_items DROP FOREIGN KEY market_items_source_fkey')
    return
  }
  await tx.exec(marketSourceItemIdentity)
  if (engine === 'sqlite') return rebuildSqliteItems(tx)
  await tx.exec(`ALTER TABLE market_items
    ADD COLUMN source_type TEXT NOT NULL DEFAULT 'repository' CHECK (char_length(source_type) <= 16),
    ADD COLUMN skill_id TEXT CHECK (char_length(skill_id) <= 64),
    ADD COLUMN request_id TEXT CHECK (char_length(request_id) <= 128),
    ALTER COLUMN repo_path DROP NOT NULL, ALTER COLUMN repo_path_type DROP NOT NULL,
    DROP CONSTRAINT market_items_source_fkey, DROP CONSTRAINT market_items_repo_path_check, ${marketItemAddedConstraints.join(', ')}`)
}

// Generate the same RFC 9562 version 8 UUID on retries and across database engines.
function migrationItemId(workspace: string, skill: string, attempt: number) {
  const hash = createHash('sha256').update(JSON.stringify(['skill-market-v51', workspace, skill, attempt])).digest()
  hash[6] = (hash[6]! & 0x0f) | 0x80
  hash[8] = (hash[8]! & 0x3f) | 0x80
  const hex = hash.toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-')
}

export async function mergeSkillMarketItems(tx: Transaction, engine: Engine, fields: Field[]) {
  const live = fields.some(field => field.table_name === legacySkillListings)
  const frozen = fields.some(field => field.table_name === frozenSkillListings)
  if (frozen && (engine !== 'mysql' || live)) throw new Error('Ambiguous v50 skill market listing tables')
  if (!live && !frozen) {
    // MySQL can commit the verified DROP before the v51 marker is recorded.
    if (engine === 'mysql' && fields.some(field => field.table_name === 'market_items' && field.column_name === 'source_type')) return
    throw new Error('Missing v50 skill market listing states')
  }
  if (engine === 'postgres') await tx.exec(`LOCK TABLE ${legacySkillListings} IN ACCESS EXCLUSIVE MODE`)
  await upgradeMarketItems(tx, engine, fields)
  const listings = engine === 'mysql' ? frozenSkillListings : legacySkillListings
  if (engine === 'mysql') {
    // Wait for in-flight v50 writers, then prevent new writes across the implicit DDL commits.
    if (live) await tx.exec(`RENAME TABLE ${legacySkillListings} TO ${frozenSkillListings}`)
    await tx.exec('START TRANSACTION')
  }
  await ensureAllOfficialMarketSources(tx)
  const pending = await tx.rows<{ workspace_id: string; skill_id: string }>(`SELECT l.workspace_id, l.skill_id FROM ${listings} l
    LEFT JOIN market_items i ON (i.workspace_id, i.skill_id) = (l.workspace_id, l.skill_id)
    WHERE i.id IS NULL ORDER BY l.workspace_id, l.skill_id`)
  for (const { workspace_id, skill_id } of pending) {
    let attempt = 0
    let itemId = migrationItemId(workspace_id, skill_id, attempt)
    while ((await tx.rows('SELECT 1 FROM market_items WHERE workspace_id = $1 AND item_id = $2::uuid', [workspace_id, itemId])).length) {
      itemId = migrationItemId(workspace_id, skill_id, ++attempt)
    }
    const inserted = await tx.run(`INSERT INTO market_items (workspace_id, item_id, source_code, kind, source_type, skill_id, request_id,
      title, summary, author_name, category, category_key, tags, repo_path, repo_path_type, status, published_at,
      created_at, updated_at, created_by_user_id, updated_by_user_id)
      SELECT l.workspace_id, $3::uuid, src.source_code, 'skill', 'official', l.skill_id, l.request_id,
        v.name, v.summary, substr(u.display_name, 1, 128), c.name, c.name_key, $4, NULL, NULL,
        CASE WHEN l.enabled THEN 'published' ELSE 'unlisted' END, l.published_at,
        l.created_at, l.updated_at, l.created_by_user_id, l.updated_by_user_id
      FROM ${listings} l JOIN managed_skill_market_publications r ON (l.skill_id, l.request_id) = (r.skill_id, r.request_id)
      JOIN managed_skill_installable_versions v ON (r.skill_id, r.version_number) = (v.skill_id, v.version_number)
      JOIN skill_market_categories c ON c.category_id = r.category_id
      JOIN managed_skills s ON (s.workspace_id, s.skill_id) = (l.workspace_id, l.skill_id)
      JOIN users u ON u.user_id = s.owner_user_id
      JOIN market_sources src ON src.workspace_id = l.workspace_id AND src.kind = 'skill' AND src.source_type = 'official'
      WHERE l.workspace_id = $1 AND l.skill_id = $2`, [workspace_id, skill_id, itemId, []])
    if (inserted !== 1) throw new Error('Missing official skill market card during migration')
  }
  const [mismatch] = await tx.rows(`SELECT 1 FROM ${listings} l LEFT JOIN market_items i
    ON (i.workspace_id, i.skill_id) = (l.workspace_id, l.skill_id)
    WHERE i.id IS NULL OR i.request_id <> l.request_id OR (i.status = 'published') <> l.enabled
    OR i.published_at <> l.published_at OR i.created_at <> l.created_at OR i.updated_at <> l.updated_at
    OR i.created_by_user_id <> l.created_by_user_id OR i.updated_by_user_id <> l.updated_by_user_id LIMIT 1`)
  if (mismatch) throw new Error('Official skill market card failed migration verification')
  await tx.exec(`DROP TABLE ${listings}`)
}
