import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  adminCreateMarketSourceSchema, adminUpdateMarketSourceSchema, createMarketItemSchema, createMarketSourceSchema, marketItemReferenceSchema, marketCategorySchema, marketItemStatusSchema, marketKindSchema,
  marketSourceCodeSchema, projectIdSchema, updateMarketItemSchema, updateMarketSourceSchema, type MarketKind,
} from '@agent-server/protocol'
import { z } from 'zod'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { LoadRepositorySkill, MarketplaceRepository } from '../../modules/marketplace/marketplace-repository.js'
import { fetchRepositorySkill } from '../../modules/marketplace/repository-skill-files.js'
import { boundedInteger, HttpError, parse, readJson, success } from './boundary.js'

const marketQuery = z.strictObject({
  kind: marketKindSchema,
  sourceCode: marketSourceCodeSchema.optional(),
  category: marketCategorySchema.optional(),
  status: marketItemStatusSchema.optional(),
  q: z.string().trim().min(1).max(120).optional(),
  cursor: z.string().min(1).max(512).optional(),
})

const marketAdminRoot = '/market/admin'
const skillMarketAdminRoot = '/admin/skills'
const sourcesAdminRoot = '/admin/market'

type MarketAccess = { root: typeof marketAdminRoot; admins: ReadonlySet<string> }
  | { root: typeof skillMarketAdminRoot | typeof sourcesAdminRoot }

export function createMarketApi(market: MarketplaceRepository, adminUserIds: readonly string[] = []) {
  return marketApi(market, { root: marketAdminRoot, admins: new Set(adminUserIds) })
}

export function createSkillMarketAdminApi(market: MarketplaceRepository) {
  // The central administration route checks the authenticated administrator before dispatching here.
  return marketApi(market, { root: skillMarketAdminRoot })
}

export function createMarketSourcesAdminApi(market: MarketplaceRepository) {
  return marketApi(market, { root: sourcesAdminRoot })
}

function marketApi(market: MarketplaceRepository, access: MarketAccess) {
  const adminRoot = access.root
  const skillAdmin = adminRoot === skillMarketAdminRoot
  const requiredKind = skillAdmin ? 'skill' : undefined

  function checkKind(kind: MarketKind) {
    if (requiredKind && kind !== requiredKind) throw new HttpError('FORBIDDEN', 403)
    return kind
  }

  return async (actor: Actor, path: string, params: URLSearchParams, request: IncomingMessage, response: ServerResponse,
    requireActiveSession: () => Promise<void>) => {
    const admin = path === adminRoot || path.startsWith(`${adminRoot}/`)
    if (!('admins' in access) && !admin) throw new HttpError('NOT_FOUND', 404)
    const canManage = !('admins' in access) || access.admins.has(actor.userId)
    if (admin && !canManage) throw new HttpError('FORBIDDEN', 403)
    const route = path.slice(admin ? adminRoot.length : '/market'.length)
    if (adminRoot === sourcesAdminRoot && route !== '/sources' && !route.startsWith('/sources/')) throw new HttpError('NOT_FOUND', 404)
    const method = request.method

    if (method === 'GET' && route === '/sources') {
      const kind = adminRoot === sourcesAdminRoot && !params.has('kind') ? undefined
        : checkKind(parse(marketKindSchema, params.get('kind') ?? requiredKind))
      return success(response, { sources: await market.sources(actor, kind, admin), canManage })
    }
    if (!admin && method === 'GET' && route === '/skills') {
      const query = parse(marketQuery.omit({ kind: true, status: true }), {
        sourceCode: params.get('sourceCode') || undefined, category: params.get('category')?.trim() || undefined,
        q: params.get('q')?.trim() || undefined, cursor: params.get('cursor') ?? undefined,
      })
      const result = await market.skillCatalog(actor, { ...query, limit: boundedInteger(params.get('limit'), 24, 1, 100) })
      await requireActiveSession()
      return success(response, result)
    }
    if (method === 'GET' && route === '/items') {
      const query = parse(marketQuery, { kind: params.get('kind') ?? requiredKind, sourceCode: params.get('sourceCode') || undefined,
        category: params.get('category')?.trim() || undefined, status: admin ? params.get('status') || undefined : undefined,
        q: params.get('q')?.trim() || undefined, cursor: params.get('cursor') ?? undefined })
      checkKind(query.kind)
      const limit = boundedInteger(params.get('limit'), 24, 1, 100)
      if (skillAdmin && params.has('page')) {
        if (query.cursor !== undefined) throw new HttpError('INVALID_INPUT', 400)
        const page = boundedInteger(params.get('page'), 1, 1, 2_147_483_647)
        const result = await market.skillItemsPage(actor, { ...query, limit, page })
        await requireActiveSession()
        return success(response, result)
      }
      return success(response, await market.items(actor, { ...query, limit }, admin))
    }

    if (!admin && method === 'GET' && route === '/skill-installations') {
      if (params.size > 1 || [...params.keys()].some(key => key !== 'scope' && key !== 'projectId')) throw new HttpError('INVALID_INPUT', 400)
      const projectId = parse(projectIdSchema.optional(), params.get('projectId') ?? undefined)
      const scope = parse(z.enum(['user', 'project']), params.get('scope') ?? (projectId ? 'project' : 'user'))
      return success(response, { items: await market.skillInstallations.list(actor, scope, projectId) })
    }
    const installation = /^\/items\/([^/]+)\/installation(?:\/(sources|refresh))?$/.exec(route)
    if (!admin && installation) {
      const id = parse(marketItemReferenceSchema, installation[1])
      if (params.size > 1 || [...params.keys()].some(key => key !== 'projectId')) throw new HttpError('INVALID_INPUT', 400)
      const projectId = parse(projectIdSchema.optional(), params.get('projectId') ?? undefined)
      if (method === 'GET' && installation[2] === 'sources') {
        const files = await market.skillInstallations.sources(actor, id, projectId)
        await requireActiveSession()
        return success(response, files)
      }
      const refresh = method === 'POST' && installation[2] === 'refresh'
      if (!refresh && (installation[2] || (method !== 'PUT' && method !== 'DELETE'))) throw new HttpError('NOT_FOUND', 404)
      if (Number(request.headers['content-length']) > 0 || request.headers['transfer-encoding']) {
        parse(z.strictObject({}), await readJson(request))
      }
      await requireActiveSession()
      if (method === 'DELETE') {
        return success(response, { id: await market.skillInstallations.uninstall(actor, id, projectId) })
      }
      const load: LoadRepositorySkill = async ({ source, item }) => {
        const files = await fetchRepositorySkill(source, item)
        await requireActiveSession()
        return files
      }
      const result = refresh ? await market.skillInstallations.refresh(actor, id, projectId, load)
        : await market.skillInstallations.install(actor, id, projectId, load)
      return success(response, result)
    }

    const item = /^\/items\/([^/]+)$/.exec(route)
    if (method === 'GET' && item) return success(response, await market.item(actor, parse(marketItemReferenceSchema, item[1]), admin, requiredKind))
    if (admin && method === 'POST' && route === '/sources') {
      const body = await readJson(request)
      const input = adminRoot === sourcesAdminRoot ? parse(adminCreateMarketSourceSchema, body) : parse(createMarketSourceSchema, body)
      checkKind(input.kind)
      await requireActiveSession()
      return success(response, await market.createSource(actor, input), 201)
    }
    if (admin && method === 'POST' && route === '/items') {
      const input = parse(createMarketItemSchema, await readJson(request))
      checkKind(input.kind)
      await requireActiveSession()
      return success(response, await market.createItem(actor, input), 201)
    }
    if (admin && method === 'PATCH' && item) {
      const id = parse(marketItemReferenceSchema, item[1])
      const input = parse(updateMarketItemSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await market.updateItem(actor, id, input, requiredKind))
    }
    const source = /^\/sources\/([^/]+)$/.exec(route)
    if (admin && method === 'PATCH' && source) {
      const code = parse(marketSourceCodeSchema, source[1])
      const body = await readJson(request)
      const input = adminRoot === sourcesAdminRoot ? parse(adminUpdateMarketSourceSchema, body) : parse(updateMarketSourceSchema, body)
      await requireActiveSession()
      return success(response, await market.updateSource(actor, code, input, adminRoot === sourcesAdminRoot ? 'allSources' : requiredKind))
    }
    if (adminRoot === sourcesAdminRoot && method === 'DELETE' && source) {
      const code = parse(marketSourceCodeSchema, source[1])
      if (Number(request.headers['content-length']) > 0 || request.headers['transfer-encoding']) {
        parse(z.strictObject({}), await readJson(request))
      }
      await requireActiveSession()
      return success(response, { sourceCode: await market.deleteSource(actor, code) })
    }
    throw new HttpError('NOT_FOUND', 404)
  }
}
