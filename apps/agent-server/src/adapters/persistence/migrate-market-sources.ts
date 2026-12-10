import { sqliteMarketSourceSchemaStatements } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'

const typeCheck = "ADD CONSTRAINT market_sources_type_check CHECK (source_type IN ('official', 'repository'))"
const repositoryCheck = `ADD CONSTRAINT market_sources_repository_check CHECK
  (source_type <> 'repository' OR (git_provider IS NOT NULL AND repo_url IS NOT NULL AND default_branch IS NOT NULL))`

async function rebuildSqliteMarketSources(tx: Transaction) {
  // market_items references the workspace/source pair. Restore the original keys before checking those references.
  const columns = 'id, workspace_id, source_code, kind, name, name_key, git_provider, repo_url, default_branch, enabled, ' +
    'sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id'
  await tx.exec(`CREATE TEMP TABLE market_sources_v44_copy AS SELECT ${columns} FROM market_sources`)
  await tx.exec('PRAGMA defer_foreign_keys = ON')
  await tx.exec('DROP TABLE market_sources')
  for (const statement of sqliteMarketSourceSchemaStatements()) await tx.exec(statement)
  await tx.exec(`INSERT INTO market_sources (${columns}) SELECT ${columns} FROM market_sources_v44_copy`)
  await tx.exec('DROP TABLE market_sources_v44_copy')
  if ((await tx.rows('PRAGMA foreign_key_check')).length) throw new Error('Invalid foreign key after rebuilding market sources')
  await tx.exec('PRAGMA defer_foreign_keys = OFF')
}

export async function migrateMarketSources(tx: Transaction, engine: Engine) {
  if (engine === 'sqlite') return rebuildSqliteMarketSources(tx)
  if (engine === 'mysql') {
    // This atomic ALTER can commit before the version marker. Retry only if it has not been applied.
    const [column] = await tx.rows(`SELECT 1 FROM information_schema.columns
      WHERE table_schema = DATABASE() AND table_name = 'market_sources' AND column_name = 'source_type'`)
    if (column) return
    await tx.exec(`ALTER TABLE market_sources
      ADD COLUMN source_type VARCHAR(16) NOT NULL DEFAULT 'repository',
      DROP CHECK market_sources_provider_check,
      MODIFY COLUMN git_provider VARCHAR(16) NULL,
      MODIFY COLUMN repo_url VARCHAR(1024) NULL,
      MODIFY COLUMN default_branch VARCHAR(255) NULL,
      ADD CONSTRAINT market_sources_provider_check CHECK (git_provider IN ('github', 'gitlab')),
      ${typeCheck}, ${repositoryCheck},
      ADD COLUMN _market_source_official_kind VARCHAR(16) GENERATED ALWAYS AS
        (CASE WHEN source_type = 'official' THEN kind ELSE NULL END) VIRTUAL,
      ADD UNIQUE INDEX market_source_official_kind (workspace_id, _market_source_official_kind)`)
    return
  }
  await tx.exec(`ALTER TABLE market_sources
    ADD COLUMN source_type TEXT NOT NULL DEFAULT 'repository' CONSTRAINT source_type_portable_length CHECK (char_length(source_type) <= 16),
    ALTER COLUMN git_provider DROP NOT NULL,
    ALTER COLUMN repo_url DROP NOT NULL,
    ALTER COLUMN default_branch DROP NOT NULL,
    ${typeCheck}, ${repositoryCheck}`)
  await tx.exec(`CREATE UNIQUE INDEX market_source_official_kind ON market_sources (workspace_id, kind) WHERE source_type = 'official'`)
}
