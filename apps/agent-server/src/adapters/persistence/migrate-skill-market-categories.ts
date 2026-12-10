import { createHash } from 'node:crypto'
import { skillMarketCategorySeedStatements, sqliteSkillReleaseSchemaStatements } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'

const releases = 'managed_skill_releases'
const categoryLookup = '(SELECT category_id FROM skill_market_categories WHERE name_key = managed_skill_releases.category_key)'

async function importLegacyCategories(tx: Transaction) {
  const missing = await tx.rows<{ name: string; name_key: string }>(`SELECT MIN(r.category) AS name, r.category_key AS name_key
    FROM managed_skill_releases r
    LEFT JOIN skill_market_categories c ON c.name_key = r.category_key
    WHERE c.id IS NULL GROUP BY r.category_key`)
  for (const row of missing) {
    const id = 'legacy-' + createHash('sha256').update(row.name_key).digest('hex')
    await tx.run(`INSERT INTO skill_market_categories
      (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
      VALUES ($1, $2, $3, 1000, FALSE, clock_timestamp(), clock_timestamp(), 'system', 'system')`, [id, row.name, row.name_key])
  }
}

async function rebuildSqliteReleases(tx: Transaction) {
  // Listings and installations hold NO ACTION references to releases. Defer them while rebuilding the parent.
  const columns = 'id, skill_id, request_id, version_number, market_commit, category, category_key, published_at, ' +
    'created_at, updated_at, created_by_user_id, updated_by_user_id, category_id'
  await tx.exec(`CREATE TEMP TABLE skill_releases_v43_copy AS SELECT *, ${categoryLookup} AS category_id FROM ${releases}`)
  await tx.exec('PRAGMA defer_foreign_keys = ON')
  await tx.exec(`DROP TABLE ${releases}`)
  for (const sql of sqliteSkillReleaseSchemaStatements()) await tx.exec(sql)
  await tx.exec(`INSERT INTO ${releases} (${columns}) SELECT ${columns} FROM skill_releases_v43_copy`)
  await tx.exec('DROP TABLE skill_releases_v43_copy')
  if ((await tx.rows('PRAGMA foreign_key_check')).length) throw new Error('Invalid foreign key after rebuilding skill releases')
  await tx.exec('PRAGMA defer_foreign_keys = OFF')
}

async function migrateMysqlReleases(tx: Transaction) {
  // Each ALTER is atomic but commits independently. The version can still be 43 after either ALTER commits.
  const [column] = await tx.rows<{ nullable: string }>(`SELECT is_nullable AS nullable FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'managed_skill_releases' AND column_name = 'category_id'`)
  if (column?.nullable === 'NO') return
  if (!column) await tx.exec(`ALTER TABLE ${releases} ADD COLUMN category_id VARCHAR(128) NULL`)
  await tx.exec(`UPDATE ${releases} SET category_id = ${categoryLookup} WHERE category_id IS NULL`)
  await tx.exec(`ALTER TABLE ${releases}
    MODIFY COLUMN category_id VARCHAR(128) NOT NULL,
    ADD INDEX managed_skill_releases_category (category_id),
    ADD CONSTRAINT managed_skill_releases_category_fkey FOREIGN KEY (category_id) REFERENCES skill_market_categories (category_id)`)
}

export async function migrateSkillMarketCategories(tx: Transaction, engine: Engine) {
  for (const sql of skillMarketCategorySeedStatements(engine)) await tx.exec(sql)
  await importLegacyCategories(tx)
  if (engine === 'sqlite') return rebuildSqliteReleases(tx)
  if (engine === 'mysql') return migrateMysqlReleases(tx)
  await tx.exec(`ALTER TABLE ${releases} ADD COLUMN category_id TEXT
    CONSTRAINT category_id_portable_length CHECK (char_length(category_id) <= 128)`)
  await tx.exec(`UPDATE ${releases} SET category_id = ${categoryLookup}`)
  await tx.exec(`ALTER TABLE ${releases} ALTER COLUMN category_id SET NOT NULL,
    ADD CONSTRAINT managed_skill_releases_category_fkey FOREIGN KEY (category_id) REFERENCES skill_market_categories (category_id)`)
  await tx.exec(`CREATE INDEX managed_skill_releases_category ON ${releases} (category_id)`)
}
