import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  createMarketItemSchema, createMarketSourceSchema, idSchema, marketCategorySchema, marketItemStatusSchema, marketKindSchema,
  marketSourceCodeSchema, updateMarketItemSchema, updateMarketSourceSchema,
} from '@agent-server/protocol'
import { z } from 'zod'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { MarketplaceRepository } from '../../modules/marketplace/marketplace-repository.js'
import { boundedInteger, HttpError, parse, readJson, success } from './boundary.js'

const marketQuery = z.strictObject({
  kind: marketKindSchema,
  sourceCode: marketSourceCodeSchema.optional(),
  category: marketCategorySchema.optional(),
  status: marketItemStatusSchema.optional(),
  q: z.string().trim().min(1).max(120).optional(),
  cursor: z.string().min(1).max(512).optional(),
})

export function createMarketApi(market: MarketplaceRepository, adminUserIds: readonly string[] = []) {
  const admins = new Set(adminUserIds)
  return async (actor: Actor, path: string, params: URLSearchParams, request: IncomingMessage, response: ServerResponse,
    requireActiveSession: () => Promise<void>) => {
    const admin = path === '/market/admin' || path.startsWith('/market/admin/')
    const canManage = admins.has(actor.userId)
    if (admin && !canManage) throw new HttpError('FORBIDDEN', 403)
    const route = path.slice(admin ? '/market/admin'.length : '/market'.length)
    const method = request.method

    if (method === 'GET' && route === '/sources') {
      const kind = parse(marketKindSchema, params.get('kind'))
      return success(response, { sources: await market.sources(actor, kind, admin), canManage })
    }
    if (method === 'GET' && route === '/items') {
      const query = parse(marketQuery, { kind: params.get('kind'), sourceCode: params.get('sourceCode') || undefined,
        category: params.get('category')?.trim() || undefined, status: admin ? params.get('status') || undefined : undefined,
        q: params.get('q')?.trim() || undefined, cursor: params.get('cursor') ?? undefined })
      return success(response, await market.items(actor, { ...query, limit: boundedInteger(params.get('limit'), 24, 1, 100) }, admin))
    }

    const item = /^\/items\/([^/]+)$/.exec(route)
    if (method === 'GET' && item) return success(response, await market.item(actor, parse(idSchema, item[1]), admin))
    if (admin && method === 'POST' && route === '/sources') {
      const input = parse(createMarketSourceSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await market.createSource(actor, input), 201)
    }
    if (admin && method === 'POST' && route === '/items') {
      const input = parse(createMarketItemSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await market.createItem(actor, input), 201)
    }
    if (admin && method === 'PATCH' && item) {
      const id = parse(idSchema, item[1])
      const input = parse(updateMarketItemSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await market.updateItem(actor, id, input))
    }
    const source = /^\/sources\/([^/]+)$/.exec(route)
    if (admin && method === 'PATCH' && source) {
      const code = parse(marketSourceCodeSchema, source[1])
      const input = parse(updateMarketSourceSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await market.updateSource(actor, code, input))
    }
    throw new HttpError('NOT_FOUND', 404)
  }
}
