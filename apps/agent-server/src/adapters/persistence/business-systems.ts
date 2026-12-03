import { businessSystemUrlSchema, type BusinessSystemCategory, type BusinessSystemDirectory } from '@agent-server/protocol'
import type { BusinessSystemRepository } from '../../modules/business-systems/ports/business-system-repository.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { Database } from './database.js'
import { checkAccess } from './model.js'

type SystemRow = BusinessSystemCategory['systems'][number] & { category_id: string; category_name: string }

export class BusinessSystemQueries implements BusinessSystemRepository {
  constructor(private readonly database: Database) {}

  list(actor: Actor): Promise<BusinessSystemDirectory> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      const rows = await tx.rows<SystemRow>(`
        SELECT c.category_id, c.name AS category_name, s.system_id AS id, s.name, s.description, s.url,
          s.product_owner_name AS "productOwnerName", s.technical_owner_name AS "technicalOwnerName"
        FROM business_system_categories c
        JOIN business_systems s ON (s.workspace_id, s.category_id) = (c.workspace_id, c.category_id)
        WHERE c.workspace_id = $1 AND c.enabled AND s.enabled
        ORDER BY (c.sort_order IS NULL), c.sort_order, c.name, c.category_id,
          (s.sort_order IS NULL), s.sort_order, s.name, s.system_id
      `, [actor.workspaceId])

      const grouped = new Map<string, SystemRow[]>()
      for (const row of rows) {
        const category = grouped.get(row.category_id)
        if (category) category.push(row)
        else grouped.set(row.category_id, [row])
      }
      return { categories: Array.from(grouped, ([id, systems]) => ({
        id, name: systems[0]!.category_name,
        systems: systems.map(system => ({
          id: system.id, name: system.name,
          description: system.description?.trim() || null,
          productOwnerName: system.productOwnerName?.trim() || null,
          technicalOwnerName: system.technicalOwnerName?.trim() || null,
          url: businessSystemUrlSchema.safeParse(system.url).data ?? null,
        })),
      })) }
    })
  }
}
