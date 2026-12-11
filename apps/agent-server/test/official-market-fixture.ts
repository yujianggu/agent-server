import type { Database } from '../src/adapters/persistence/database.js'

export async function insertOfficialMarketSources(database: Database) {
  await database.transaction(tx => tx.run(`INSERT INTO market_sources
    (source_code, kind, source_type, name, git_provider, repo_url) VALUES
    ('official-skill', 'skill', 'official', '官方技能', 'gitlab', 'https://git.example.org/fixtures/skills'),
    ('official-plugin', 'plugin', 'official', '官方插件', 'gitlab', 'https://git.example.org/fixtures/plugins')
    ON CONFLICT (source_code) DO NOTHING`))
}
