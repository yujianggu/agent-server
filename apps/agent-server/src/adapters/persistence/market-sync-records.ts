import {
  marketSyncTaskSchema,
  marketSyncDetailSchema,
  type MarketSyncTask,
  type RepositoryMarketSource,
} from '@agent-server/protocol'
import type { SyncFilter } from '../../modules/marketplace/marketplace-repository.js'
import { withAuditUser } from '../../audit-actor.js'
import { normalizeSkillCode } from '../../modules/managed-skills/validate-source.js'
import type { Database, Transaction } from './database.js'
import { insertWithIdentity } from './generated-identity.js'
import { StoreError, type Actor } from './model.js'
import { lockInstallCatalog } from './skill-install-git-operations.js'

type Row = Record<string, unknown>
export type Source = RepositoryMarketSource & { id: string; lastCommit: string | null; skillsRoot: string }
// Preserve the audit trail for deleted sources without mixing it into a new source of the same name.
const historyScope = `source_code=$1 AND source_id=COALESCE((SELECT id FROM market_sources WHERE source_code=$1),source_id)`

// Select public properties through the protocol schema. Never expose worker leases or the pending write plan.
function publicFields(row: Row) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase()),
      value instanceof Date
        ? value.toISOString()
        : value != null && (key === 'id' || key.endsWith('_id'))
          ? String(value)
          : value,
    ])
  )
}

export function taskView(row: Row) {
  const snapshot = row.config_snapshot as { force?: boolean; noChanges?: boolean } | null
  return marketSyncTaskSchema.parse({
    ...publicFields(row), force: snapshot?.force === true, noChanges: snapshot?.noChanges === true,
  })
}
export async function requireSyncAdmin(tx: Transaction, actor: Actor) {
  const [admin] = await tx.rows<{ username: string }>(
    `SELECT username FROM users
    WHERE user_id=$1 AND active AND platform_role='admin' FOR SHARE`,
    [actor.userId]
  )
  if (!admin) throw new StoreError('FORBIDDEN', 403)
  return admin.username
}

export async function syncSource(tx: Transaction, code: string): Promise<Source> {
  const [s] = await tx.rows<{
    id: string
    kind: RepositoryMarketSource['kind']
    name: string
    repo_url: string
    default_branch: string
    git_provider: 'github' | 'gitlab'
    skills_root: string
    enabled: boolean
    sort_order: number
    last_market_commit: string | null
  }>(
    `SELECT id,kind,name,repo_url,
    default_branch,git_provider,skills_root,enabled,sort_order,last_market_commit FROM market_sources
    WHERE kind IN ('skill', 'plugin') AND source_type='repository' AND source_code=$1 FOR UPDATE`,
    [code]
  )
  if (!s) throw new StoreError('NOT_FOUND', 404)
  return {
    id: String(s.id),
    sourceCode: code,
    sourceType: 'repository',
    kind: s.kind,
    name: s.name,
    repoUrl: s.repo_url,
    gitProvider: s.git_provider,
    defaultBranch: s.default_branch,
    enabled: s.enabled,
    sortOrder: s.sort_order,
    skillsRoot: s.skills_root,
    lastCommit: s.last_market_commit,
  }
}

export async function assertNoSync(tx: Transaction, code: string) {
  const rows = await tx.rows(
    `SELECT id FROM market_source_sync_tasks WHERE status IN ('pending','running')
    AND source_code=$1 LIMIT 1`,
    [code]
  )
  if (rows.length) throw new StoreError('MARKET_SYNC_BUSY', 409)
}

export async function addExclusion(tx: Transaction, sourceId: string, skillCode: string, reason?: string) {
  await tx.run(
    `INSERT INTO market_source_skill_exclusions (source_id,skill_code,reason)
    VALUES (CAST($1 AS BIGINT),$2,$3) ON CONFLICT (source_id,skill_code) DO NOTHING`,
    [sourceId, skillCode, reason ?? null]
  )
}

export class MarketSyncRecords {
  constructor(protected readonly db: Database) {}

  enqueue(actor: Actor, code: string, parent?: string, force = false): Promise<MarketSyncTask> {
    return withAuditUser(actor.userId, () =>
      this.db.transaction(async (tx) => {
        await lockInstallCatalog(tx)
        const username = await requireSyncAdmin(tx, actor)
        const s = await syncSource(tx, code)
        const [active] = await tx.rows(
          `SELECT * FROM market_source_sync_tasks WHERE source_id=CAST($1 AS BIGINT)
        AND status IN ('pending','running')`,
          [s.id]
        )
        if (active) return taskView(active)
        if (parent) {
          const [prior] = await tx.rows(
            `SELECT 1 FROM market_source_sync_tasks WHERE id=CAST($1 AS BIGINT)
          AND source_id=CAST($2 AS BIGINT) AND status IN ('failed','partial_success')`,
            [parent, s.id]
          )
          if (!prior) throw new StoreError('INVALID_INPUT', 400)
        }
        const id = await insertWithIdentity(
          tx,
          `INSERT INTO market_source_sync_tasks (source_id,source_code,source_name,
        repo_url,repo_ref,skills_root,internal_branch,trigger_type,parent_task_id,operator_username,before_commit,config_snapshot)
        VALUES (CAST($1 AS BIGINT),$2,$3,$4,$5,$6,$7,$8,CAST($9 AS BIGINT),$10,$11,$12::jsonb)`,
          [
            s.id,
            code,
            s.name,
            s.repoUrl,
            s.defaultBranch,
            s.skillsRoot,
            'external/' + code,
            parent ? 'retry' : 'manual',
            parent ?? null,
            username,
            s.lastCommit,
            JSON.stringify({ ...s, force }),
          ]
        )
        await tx.run("UPDATE market_sources SET sync_status='pending' WHERE source_code=$1", [code])
        const [task] = await tx.rows('SELECT * FROM market_source_sync_tasks WHERE id=CAST($1 AS BIGINT)', [id])
        return taskView(task!)
      })
    )
  }

  history(actor: Actor, code: string, filter: SyncFilter) {
    return this.db.transaction(async (tx) => {
      await requireSyncAdmin(tx, actor)
      const args: unknown[] = [code]
      const where = [historyScope]
      function add(name: string, value: unknown) {
        if (value != null) where.push(name + '$' + args.push(value))
      }
      add('status=', filter.status)
      add('operator_username=', filter.operator)
      add('created_at >= ', filter.from)
      add('created_at <= ', filter.to)
      const sql = ' FROM market_source_sync_tasks WHERE ' + where.join(' AND ')
      const [total] = await tx.rows('SELECT count(*) AS size' + sql, args)
      const rows = await tx.rows(
        'SELECT *' + sql + ' ORDER BY id DESC LIMIT $' + (args.length + 1) + ' OFFSET $' + (args.length + 2),
        [...args, filter.limit, (filter.page - 1) * filter.limit]
      )
      return { items: rows.map(taskView), total: Number(total!.size) }
    })
  }

  record(actor: Actor, code: string, id: string) {
    return this.db.transaction(async (tx) => {
      await requireSyncAdmin(tx, actor)
      const [task] = await tx.rows(
        `SELECT * FROM market_source_sync_tasks WHERE ${historyScope} AND id=CAST($2 AS BIGINT)`,
        [code, id]
      )
      if (!task) throw new StoreError('NOT_FOUND', 404)
      const rows = await tx.rows('SELECT * FROM market_source_sync_details WHERE task_id=CAST($1 AS BIGINT) ORDER BY id', [
        id,
      ])
      return { task: taskView(task), details: rows.map((row) => marketSyncDetailSchema.parse(publicFields(row))) }
    })
  }

  exclusions(actor: Actor, code: string) {
    return this.db.transaction(async (tx) => {
      await requireSyncAdmin(tx, actor)
      const s = await syncSource(tx, code)
      const rows = await tx.rows<{ skill_code: string; reason: string | null }>(
        `SELECT skill_code,reason FROM market_source_skill_exclusions
        WHERE source_id=CAST($1 AS BIGINT) ORDER BY skill_code`,
        [s.id]
      )
      return { items: rows.map((row) => ({ skillCode: row.skill_code, reason: row.reason })) }
    })
  }

  exclude(actor: Actor, code: string, skill: string, reason?: string) {
    return this.setExclusion(actor, code, skill, true, reason)
  }

  include(actor: Actor, code: string, skill: string) {
    return this.setExclusion(actor, code, skill, false)
  }

  private setExclusion(actor: Actor, code: string, skill: string, exclude: boolean, reason?: string) {
    const skillCode = normalizeSkillCode(skill)
    return withAuditUser(actor.userId, () =>
      this.db.transaction(async (tx) => {
        await lockInstallCatalog(tx)
        await requireSyncAdmin(tx, actor)
        const s = await syncSource(tx, code)
        await assertNoSync(tx, code)
        if (exclude) {
          await addExclusion(tx, s.id, skillCode, reason)
          await tx.run(
            `UPDATE market_items SET status='unlisted',unlisted_reason='excluded'
          WHERE source_code=$1 AND ${s.kind === 'plugin' ? 'plugin_code' : 'skill_code'}=$2 AND status='published'`,
            [code, skillCode]
          )
        } else {
          await tx.run('DELETE FROM market_source_skill_exclusions WHERE source_id=CAST($1 AS BIGINT) AND skill_code=$2', [
            s.id,
            skillCode,
          ])
        }
        return { skillCode }
      })
    )
  }
}
