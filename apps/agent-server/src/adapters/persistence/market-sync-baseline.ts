import { createHash } from 'node:crypto'
import type { Transaction } from './database.js'
import type { Source } from './market-sync-records.js'

// Compare the state *after* successful publication. The same upstream commit can
// require work after changing scan settings, deleting a card or lifting an exclusion.
export async function syncInputHash(tx: Transaction, source: Source, cleanupDrafts = true) {
  const cards = await tx.rows(
    `SELECT id,skill_code,plugin_code,repo_path,repo_path_type,status,unlisted_reason,
      version_number,content_hash,market_commit,updated_at FROM market_items
      WHERE source_code=$1 AND kind=$2 AND source_type='repository' ORDER BY id`,
    [source.sourceCode, source.kind]
  )
  const exclusions = await tx.rows(
    `SELECT skill_code FROM market_source_item_exclusions WHERE source_id=CAST($1 AS BIGINT) ORDER BY skill_code`,
    [source.id]
  )
  const inputs = [source.kind, source.gitProvider, source.repoUrl, source.defaultBranch, source.skillsRoot, cards, exclusions]
  // Older scans could leave a deleted directory behind when a manual card reused its code.
  // Invalidate only those baselines so the next ordinary scan performs the cleanup once.
  const manual = new Set(cards.filter(card => card.version_number === null).map(card => card.plugin_code ?? card.skill_code))
  const hash = createHash('sha256').update(JSON.stringify(inputs))
  if (cleanupDrafts && exclusions.some(row => manual.has(row.skill_code))) hash.update('cleanup-excluded-drafts')
  return hash.digest('hex')
}

type Previous = {
  status: string
  upstream_commit: string | null
  after_commit: string | null
  config_snapshot: { syncInputHash?: string } | null
}

export async function previousSync(tx: Transaction, source: Source, taskId: string) {
  // Never look past a failure or partial publication to an older success.
  const [last] = await tx.rows<Previous>(
    `SELECT status,upstream_commit,after_commit,config_snapshot FROM market_source_sync_tasks
      WHERE source_id=CAST($1 AS BIGINT) AND id<CAST($2 AS BIGINT) ORDER BY id DESC LIMIT 1`,
    [source.id, taskId]
  )
  if (last?.status !== 'success' || !last.upstream_commit || last.after_commit !== source.lastCommit) return
  const hash = last.config_snapshot?.syncInputHash
  if (hash && hash === await syncInputHash(tx, source)) return { upstream: last.upstream_commit, hash }
}

export async function finishUnchanged(tx: Transaction, source: Source, taskId: string, upstream: string, hash: string) {
  const now = new Date()
  const snapshot = { ...source, syncInputHash: hash, noChanges: true }
  await tx.run(
    `UPDATE market_source_sync_tasks SET status='success',phase='finished',upstream_commit=$2,after_commit=$3,
      config_snapshot=$4::jsonb,finished_at=$5,lease_until=NULL,worker_id=NULL,error_message=NULL WHERE id=CAST($1 AS BIGINT)`,
    [taskId, upstream, source.lastCommit, JSON.stringify(snapshot), now]
  )
  await tx.run(
    `UPDATE market_sources SET sync_status='success',last_sync_commit=$2,last_synced_at=$3 WHERE id=CAST($1 AS BIGINT)`,
    [source.id, upstream, now]
  )
}
