import { createHash } from 'node:crypto'
import { officialMarketSourceNames, type MarketKind } from '@agent-server/protocol'
import type { Transaction } from './database.js'
import { directoryNameKey } from './directory-names.js'

export async function ensureOfficialMarketSources(tx: Transaction, workspaceId: string) {
  const workspace = await tx.rows('SELECT id FROM workspaces WHERE workspace_id = $1 FOR UPDATE', [workspaceId])
  if (!workspace.length) return
  const existing = await tx.rows<{ kind: MarketKind }>(
    "SELECT kind FROM market_sources WHERE workspace_id = $1 AND source_type = 'official'", [workspaceId])
  const suffix = createHash('sha256').update(workspaceId).digest('hex').slice(0, 24)
  for (const [kind, name] of Object.entries(officialMarketSourceNames)) {
    if (existing.some(source => source.kind === kind)) continue
    const baseCode = `official-${kind}-${suffix}`
    let codeIndex = 1
    let nameIndex = 1
    for (;;) {
      const code = codeIndex === 1 ? baseCode : `${baseCode}-${codeIndex}`
      const label = nameIndex === 1 ? name : `${name}（平台 ${nameIndex}）`
      const key = directoryNameKey(label)
      const inserted = await tx.run(`INSERT INTO market_sources
        (workspace_id, source_code, kind, source_type, name, name_key, git_provider, repo_url, default_branch,
         enabled, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
        VALUES ($1, $2, $3, 'official', $4, $5, NULL, NULL, NULL, TRUE, 0, now(), now(), 'system', 'system')
        ON CONFLICT DO NOTHING`, [workspaceId, code, kind, label, key])
      if (inserted) break
      // Preserve legacy repositories occupying the code or display name, including in other workspaces.
      const conflicts = await tx.rows<{ workspace_id: string; source_code: string; name_key: string; source_type: string; kind: string }>(
        `SELECT workspace_id, source_code, name_key, source_type, kind FROM market_sources
         WHERE source_code = $2 OR (workspace_id = $1 AND (name_key = $3 OR (source_type = 'official' AND kind = $4)))`,
        [workspaceId, code, key, kind])
      if (conflicts.some(row => row.workspace_id === workspaceId && row.source_type === 'official' && row.kind === kind)) break
      if (conflicts.some(row => row.source_code === code)) codeIndex++
      if (conflicts.some(row => row.workspace_id === workspaceId && row.name_key === key)) nameIndex++
    }
  }
}

export async function ensureAllOfficialMarketSources(tx: Transaction) {
  const missing = await tx.rows<{ workspace_id: string }>(`
    SELECT w.workspace_id FROM workspaces w WHERE (SELECT COUNT(DISTINCT s.kind) FROM market_sources s
      WHERE s.workspace_id = w.workspace_id AND s.source_type = 'official') < 2
    ORDER BY w.workspace_id`)
  for (const { workspace_id } of missing) await ensureOfficialMarketSources(tx, workspace_id)
}
