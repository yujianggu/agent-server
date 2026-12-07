import type { ExpertMarketClassification, ExpertMarketDomain } from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { Transaction } from './database.js'
import { checkAccess, StoreError } from './model.js'

export type ClassificationRow = {
  domain_id: string | null
  domain_name: string | null
  category_id: string | null
  category_name: string | null
}

type TaxonomyRow = ClassificationRow & { domain_id: string; domain_name: string }

export const classificationColumns = `market_domain.domain_id, market_domain.name AS domain_name,
  market_category.category_id, market_category.name AS category_name`

export const classificationJoins = `LEFT JOIN expert_market_categories market_category ON market_category.category_id = market.category_id
  LEFT JOIN expert_market_domains market_domain ON market_domain.domain_id = market_category.domain_id`

export function presentClassification({ domain_id, domain_name, category_id, category_name }: ClassificationRow): ExpertMarketClassification | null {
  if (domain_id === null || domain_name === null || category_id === null || category_name === null) return null
  return { domain: { id: domain_id, name: domain_name }, category: { id: category_id, name: category_name } }
}

export async function listExpertMarketTaxonomy(tx: Transaction, actor: Actor): Promise<ExpertMarketDomain[]> {
  await checkAccess(tx, actor, null)
  const rows = await tx.rows<TaxonomyRow>(`
    SELECT ${classificationColumns}
    FROM expert_market_domains market_domain
    LEFT JOIN expert_market_categories market_category ON market_category.domain_id = market_domain.domain_id AND market_category.enabled
    WHERE market_domain.enabled
    ORDER BY market_domain.sort_order, market_domain.domain_id, market_category.sort_order, market_category.category_id
  `)
  const domains = new Map<string, ExpertMarketDomain>()
  for (const row of rows) {
    let domain = domains.get(row.domain_id)
    if (!domain) {
      domain = { id: row.domain_id, name: row.domain_name, categories: [] }
      domains.set(row.domain_id, domain)
    }
    if (row.category_id !== null && row.category_name !== null) {
      domain.categories.push({ id: row.category_id, name: row.category_name })
    }
  }
  return [...domains.values()]
}

export async function requireActiveMarketCategory(tx: Transaction, categoryId: string | null | undefined): Promise<string> {
  if (!categoryId) throw new StoreError('EXPERT_MARKET_CATEGORY_UNAVAILABLE', 422)
  const [category] = await tx.rows<{ category_id: string }>(`
    SELECT market_category.category_id
    FROM expert_market_categories market_category
    JOIN expert_market_domains market_domain ON market_domain.domain_id = market_category.domain_id
    WHERE market_category.category_id = $1 AND market_category.enabled AND market_domain.enabled
    FOR SHARE
  `, [categoryId])
  if (!category) throw new StoreError('EXPERT_MARKET_CATEGORY_UNAVAILABLE', 422)
  return category.category_id
}
