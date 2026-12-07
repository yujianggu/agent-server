import type { Transaction } from './database.js'
import { directoryNameKey } from './directory-names.js'

type LegacySource = {
  workspace_id: string
  source_code: string
  name: string
  repo_url: string
  has_plugins: boolean | number
  has_skills: boolean | number
}

function skillSourceName(name: string, suffix: string): string {
  const prefix = Array.from(name)
  while (prefix.length) {
    const candidate = prefix.join('').trimEnd() + suffix
    if (candidate.length <= 80 && Buffer.byteLength(directoryNameKey(candidate)) <= 256) return candidate
    prefix.pop()
  }
  return suffix
}

async function splitSource(tx: Transaction, source: LegacySource): Promise<void> {
  const { workspace_id: workspace, source_code: originalCode } = source
  for (let n = 1; ; n += 1) {
    const codeSuffix = n === 1 ? '-skill' : `-skill-${n}`
    const code = originalCode.slice(0, 64 - codeSuffix.length).replace(/-+$/, '') + codeSuffix
    const name = skillSourceName(source.name, n === 1 ? '（技能）' : `（技能 ${n}）`)
    const key = directoryNameKey(name)
    const [conflict] = await tx.rows(`SELECT 1 FROM market_sources
      WHERE source_code = $1 OR (workspace_id = $2 AND name_key = $3)`, [code, workspace, key])
    if (conflict) continue

    await tx.run(`INSERT INTO market_sources (workspace_id, source_code, kind, name, name_key, git_provider, repo_url,
        default_branch, enabled, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
      SELECT workspace_id, $3, 'skill', $4, $5, git_provider, repo_url,
        default_branch, enabled, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id
      FROM market_sources WHERE (workspace_id, source_code) = ($1, $2)`, [workspace, originalCode, code, name, key])
    await tx.run(`UPDATE market_items SET source_code = $3
      WHERE (workspace_id, source_code, kind) = ($1, $2, 'skill')`, [workspace, originalCode, code])
    return
  }
}

export async function classifyMarketSources(tx: Transaction): Promise<void> {
  const sources = await tx.rows<LegacySource>(`SELECT s.workspace_id, s.source_code, s.name, s.repo_url,
      EXISTS (SELECT 1 FROM market_items i WHERE (i.workspace_id, i.source_code, i.kind) = (s.workspace_id, s.source_code, 'plugin')) AS has_plugins,
      EXISTS (SELECT 1 FROM market_items i WHERE (i.workspace_id, i.source_code, i.kind) = (s.workspace_id, s.source_code, 'skill')) AS has_skills
    FROM market_sources s ORDER BY s.source_code`)
  for (const source of sources) {
    if (source.has_plugins && source.has_skills) {
      await splitSource(tx, source)
    } else if (!source.has_plugins && (source.has_skills || source.source_code === 'openai-skills' ||
      source.repo_url === 'https://github.com/openai/skills')) {
      await tx.run("UPDATE market_sources SET kind = 'skill' WHERE (workspace_id, source_code) = ($1, $2)",
        [source.workspace_id, source.source_code])
    }
  }
}
