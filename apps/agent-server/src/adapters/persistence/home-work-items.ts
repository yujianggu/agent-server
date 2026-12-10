import { homeWorkItemIdSchema, idSchema, type CreateHomeWorkItem, type HomeWorkItem } from '@agent-server/protocol'
import type { HomeWorkItemRepository } from '../../modules/home-work-items/repository.js'
import type { Database, Transaction } from './database.js'
import { insertWithIdentity } from './generated-identity.js'
import { claimRequest, recordRequest, requestKey } from './idempotency.js'
import { checkAccess, StoreError, type Actor } from './model.js'

type Row = Omit<HomeWorkItem, 'id' | 'updatedAt' | 'completedAt'> & {
  id: string | number; updated_at: Date; completed_at: Date | null
}
const select = `SELECT id, kind, title, summary, source_label AS source,
  reference_code AS "reference", task, due_date AS "dueDate", completion_note AS "completionNote", updated_at, completed_at
  FROM home_work_items WHERE workspace_id = $1 AND user_id = $2`

function item({ id, updated_at, completed_at, ...fields }: Row): HomeWorkItem {
  return { ...fields, id: String(id), updatedAt: updated_at.toISOString(), completedAt: completed_at?.toISOString() ?? null }
}

async function resolveReference(tx: Transaction, actor: Actor, reference: string) {
  if (homeWorkItemIdSchema.safeParse(reference).success) return reference
  if (!idSchema.safeParse(reference).success) throw new StoreError('NOT_FOUND', 404)
  const [alias] = await tx.rows<{ work_item_id: string | number }>(`SELECT work_item_id FROM home_work_item_legacy_ids
    WHERE workspace_id = $1 AND user_id = $2 AND legacy_id = $3`, [actor.workspaceId, actor.userId, reference.toLowerCase()])
  if (!alias) throw new StoreError('NOT_FOUND', 404)
  return String(alias.work_item_id)
}

async function find(tx: Transaction, actor: Actor, id: string, lock = false) {
  const [row] = await tx.rows<Row>(select + ' AND id = CAST($3 AS BIGINT)' + (lock ? ' FOR UPDATE' : ''),
    [actor.workspaceId, actor.userId, id])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  return item(row)
}

export class HomeWorkItemQueries implements HomeWorkItemRepository {
  constructor(private readonly database: Database) {}

  list(actor: Actor) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const rows = await tx.rows<Row>(select + ' ORDER BY updated_at DESC, home_work_items.id DESC', [actor.workspaceId, actor.userId])
      return { items: rows.map(item) }
    })
  }

  create(actor: Actor, input: CreateHomeWorkItem, key?: string) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const claim = key && requestKey(actor, 'home', 'create-work-item', key)
      if (claim) {
        const existing = await claimRequest<HomeWorkItem>(tx, claim, input)
        if (existing) return existing
      }
      const id = await insertWithIdentity(tx, `INSERT INTO home_work_items
        (workspace_id, user_id, kind, title, summary, source_label, reference_code, task, due_date)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [actor.workspaceId, actor.userId,
        input.kind, input.title, input.summary ?? null, input.source ?? null, input.reference ?? null, input.task ?? null, input.dueDate ?? null])
      if (!id) throw new Error('Expected new work item ID')
      const result = await find(tx, actor, id)
      if (claim) await recordRequest(tx, claim, result)
      return result
    })
  }

  complete(actor: Actor, reference: string, note: string) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const id = await resolveReference(tx, actor, reference)
      const existing = await find(tx, actor, id, true)
      if (existing.completedAt && existing.completionNote === note) return existing
      if (!existing.task || existing.completedAt) throw new StoreError('WORK_ITEM_NOT_PENDING', 409)
      const now = tx.engine === 'postgres' ? "(now() AT TIME ZONE 'UTC')" : 'now()'
      await tx.run(`UPDATE home_work_items SET completed_at = ${now}, completion_note = $4
        WHERE workspace_id = $1 AND user_id = $2 AND id = CAST($3 AS BIGINT)`, [actor.workspaceId, actor.userId, id, note])
      return find(tx, actor, id)
    })
  }
}
