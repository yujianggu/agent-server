import { businessSystemUrlSchema, type BusinessSystemCategory, type BusinessSystemDirectory } from '@agent-server/protocol'
import type { BusinessSystemRepository } from '../../modules/business-systems/ports/business-system-repository.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { Database } from './database.js'
import { checkAccess } from './model.js'

export class BusinessSystemQueries implements BusinessSystemRepository {
  constructor(private readonly database: Database) {}

  list(actor: Actor): Promise<BusinessSystemDirectory> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      const categories = await tx.rows<BusinessSystemCategory>(`
        SELECT category.id, category.name, jsonb_agg(jsonb_build_object(
          'id', system.id,
          'name', system.name,
          'description', system.description,
          'productOwnerName', system.product_owner_name,
          'technicalOwnerName', system.technical_owner_name,
          'url', system.url
        ) ORDER BY system.sort_order NULLS LAST, system.name, system.id) AS systems
        FROM business_system_categories category
        JOIN business_systems system ON (system.workspace_id, system.category_id) = (category.workspace_id, category.id)
          AND system.enabled
        WHERE category.workspace_id = $1 AND category.enabled
        GROUP BY category.workspace_id, category.id, category.name, category.sort_order
        ORDER BY category.sort_order NULLS LAST, category.name, category.id
      `, [actor.workspaceId])

      return { categories: categories.map(({ id, name, systems }) => ({
        id, name,
        systems: systems.map((system) => ({
          ...system,
          description: system.description?.trim() || null,
          productOwnerName: system.productOwnerName?.trim() || null,
          technicalOwnerName: system.technicalOwnerName?.trim() || null,
          url: businessSystemUrlSchema.safeParse(system.url).data ?? null,
        })),
      })) }
    })
  }
}
