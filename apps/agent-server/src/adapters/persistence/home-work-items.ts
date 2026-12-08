import { randomUUID } from 'node:crypto'
import type { CreateHomeWorkItem, HomeWorkItem } from '@agent-server/protocol'
import type { HomeWorkItemRepository } from '../../modules/home-work-items/repository.js'
import type { Database, Transaction } from './database.js'
import { claimRequest, recordRequest, requestKey } from './idempotency.js'
import { checkAccess, StoreError, type Actor } from './model.js'

type Row = Omit<HomeWorkItem, 'updatedAt' | 'completedAt'> & { updated_at: Date; completed_at: Date | null }
const select = `SELECT work_item_id AS id, kind, title, summary, source_label AS source,
  reference_code AS "reference", task, due_date AS "dueDate", completion_note AS "completionNote", updated_at, completed_at
  FROM home_work_items WHERE workspace_id = $1 AND user_id = $2`

function item({ updated_at, completed_at, ...fields }: Row): HomeWorkItem {
  return { ...fields, updatedAt: updated_at.toISOString(), completedAt: completed_at?.toISOString() ?? null }
}

async function find(tx: Transaction, actor: Actor, id: string, lock = false) {
  const [row] = await tx.rows<Row>(select + ' AND work_item_id = $3' + (lock ? ' FOR UPDATE' : ''),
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
      const id = randomUUID()
      await tx.run(`INSERT INTO home_work_items
        (workspace_id, user_id, work_item_id, kind, title, summary, source_label, reference_code, task, due_date)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [actor.workspaceId, actor.userId, id,
        input.kind, input.title, input.summary ?? null, input.source ?? null, input.reference ?? null, input.task ?? null, input.dueDate ?? null])
      const result = await find(tx, actor, id)
      if (claim) await recordRequest(tx, claim, result)
      return result
    })
  }

  complete(actor: Actor, id: string, note: string) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const existing = await find(tx, actor, id, true)
      if (existing.completedAt && existing.completionNote === note) return existing
      if (!existing.task || existing.completedAt) throw new StoreError('WORK_ITEM_NOT_PENDING', 409)
      await tx.run(`UPDATE home_work_items SET completed_at = now(), completion_note = $4
        WHERE workspace_id = $1 AND user_id = $2 AND work_item_id = $3`, [actor.workspaceId, actor.userId, id, note])
      return find(tx, actor, id)
    })
  }
}
