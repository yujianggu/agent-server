import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  managedSkillCommitSchema, adminCreateMarketSourceSchema, adminUpdateMarketSourceSchema, createMarketItemSchema, createMarketSourceSchema, marketItemReferenceSchema, marketCategorySchema, marketItemStatusSchema, marketKindSchema,
  marketItemIdSchema, marketItemSchema, marketSkillCodeSchema, marketSourceCodeSchema, marketSourceConnectionSchema, projectIdSchema, repositorySkillInstallSchema, updateMarketItemSchema, updateMarketSourceSchema, type MarketKind,
} from '@agent-server/protocol'
import { z } from 'zod'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { MarketplaceRepository } from '../../modules/marketplace/marketplace-repository.js'
import { testMarketConnection } from '../../modules/managed-skills/runtime.js'
import { installedZip, sendArchive, sourceSyncApi } from './market-sync.js'
import { boundedInteger, HttpError, parse, readJson, success } from './boundary.js'

const marketQuery = z.strictObject({
  kind: marketKindSchema,
  sourceCode: marketSourceCodeSchema.optional(),
  category: marketCategorySchema.optional(),
  status: marketItemStatusSchema.optional(),
  q: z.string().trim().min(1).max(120).optional(),
  cursor: z.string().min(1).max(512).optional(),
})

const reviewedMarketCard = z.strictObject({
  sourceCode: marketSourceCodeSchema, title: marketItemSchema.shape.title, status: marketItemStatusSchema,
  repoPath: marketItemSchema.shape.repoPath, repoPathType: marketItemSchema.shape.repoPathType,
  repoRef: marketItemSchema.shape.repoRef, repoRefType: marketItemSchema.shape.repoRefType,
  expectedVersion: z.int().positive().nullable(),
})

const reviewedMarketSkill = reviewedMarketCard.extend({ skillCode: marketSkillCodeSchema })
const reviewedMarketPlugin = reviewedMarketCard.extend({ pluginCode: marketSkillCodeSchema.nullable() })
const published = { status: z.literal('published') }
const reviewedPublished = {
  skill: reviewedMarketSkill.extend(published),
  plugin: reviewedMarketPlugin.extend(published),
}

const pluginMarketAdminRoot = '/admin/plugins'
const marketAdminRoot = '/market/admin'
const skillMarketAdminRoot = '/admin/skills'
const sourcesAdminRoot = '/admin/market'

type MarketAccess = { root: typeof marketAdminRoot; admins: ReadonlySet<string> }
  | { root: typeof skillMarketAdminRoot | typeof pluginMarketAdminRoot | typeof sourcesAdminRoot }

export function createMarketApi(market: MarketplaceRepository, adminUserIds: readonly string[] = []) {
  return marketApi(market, { root: marketAdminRoot, admins: new Set(adminUserIds) })
}

export function createSkillMarketAdminApi(market: MarketplaceRepository, kind: MarketKind = 'skill') {
  // The central administration route checks the authenticated administrator before dispatching here.
  return marketApi(market, { root: kind === 'skill' ? skillMarketAdminRoot : pluginMarketAdminRoot })
}

export function createMarketSourcesAdminApi(market: MarketplaceRepository) {
  return marketApi(market, { root: sourcesAdminRoot })
}

function marketApi(market: MarketplaceRepository, access: MarketAccess) {
  const adminRoot = access.root
  const requiredKind = adminRoot === skillMarketAdminRoot ? 'skill' : adminRoot === pluginMarketAdminRoot ? 'plugin' : undefined
  const expected = requiredKind ? reviewedPublished[requiredKind] : z.union([reviewedPublished.skill, reviewedPublished.plugin])
  const cardPatch = z.union([updateMarketItemSchema, z.strictObject({ status: z.literal('unlisted'), expected })])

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
    async function sendQuery(result: unknown) {
      await requireActiveSession()
      return success(response, result)
    }
    if (adminRoot===sourcesAdminRoot && /^\/sources\/[^/]+\//.test(route)) {
      return sourceSyncApi(market.sourceSync,actor,route,params,request,response,requireActiveSession)
    }

    if (adminRoot === sourcesAdminRoot && method === 'POST' && route === '/sources/test-connection') {
      const source = parse(marketSourceConnectionSchema, await readJson(request))
      await requireActiveSession()
      const credential = source.sourceType === 'official' && !source.credential && source.sourceCode
        ? await market.officialCredential(actor, { ...source, sourceCode: source.sourceCode })
        : source.credential
      return sendQuery(await testMarketConnection({ ...source, credential }))
    }
    if (method === 'GET' && route === '/sources') {
      const kind = adminRoot === sourcesAdminRoot && !params.has('kind') ? undefined
        : checkKind(parse(marketKindSchema, params.get('kind') ?? requiredKind))
      return sendQuery({ sources: await market.sources(actor, kind, admin, adminRoot === sourcesAdminRoot), canManage })
    }
    if (!admin && method === 'GET' && (route === '/skills' || route === '/plugins')) {
      const query = parse(marketQuery.omit({ kind: true, status: true }), {
        sourceCode: params.get('sourceCode') || undefined, category: params.get('category')?.trim() || undefined,
        q: params.get('q')?.trim() || undefined, cursor: params.get('cursor') ?? undefined,
      })
      const result = await market.skillCatalog(actor, { ...query, limit: boundedInteger(params.get('limit'), 24, 1, 100) },
        route === '/plugins' ? 'plugin' : 'skill')
      return sendQuery(result)
    }
    if (method === 'GET' && route === '/items') {
      const query = parse(marketQuery, { kind: params.get('kind') ?? requiredKind, sourceCode: params.get('sourceCode') || undefined,
        category: params.get('category')?.trim() || undefined, status: admin ? params.get('status') || undefined : undefined,
        q: params.get('q')?.trim() || undefined, cursor: params.get('cursor') ?? undefined })
      checkKind(query.kind)
      const limit = boundedInteger(params.get('limit'), 24, 1, 100)
      if (requiredKind && params.has('page')) {
        if (query.cursor !== undefined) throw new HttpError('INVALID_INPUT', 400)
        const page = boundedInteger(params.get('page'), 1, 1, 2_147_483_647)
        const result = await market.skillItemsPage(actor, { ...query, limit, page }, requiredKind)
        return sendQuery(result)
      }
      return sendQuery(await market.items(actor, { ...query, limit }, admin))
    }

    if (!admin && method === 'GET' && (route === '/skill-installations' || route === '/plugin-installations')) {
      if (params.size > 1 || [...params.keys()].some(key => key !== 'scope' && key !== 'projectId')) throw new HttpError('INVALID_INPUT', 400)
      const projectId = parse(projectIdSchema.optional(), params.get('projectId') ?? undefined)
      const scope = parse(z.enum(['user', 'project']), params.get('scope') ?? (projectId ? 'project' : 'user'))
      const installs = route === '/plugin-installations' ? market.pluginInstallations : market.skillInstallations
      return sendQuery({ items: await installs.list(actor, scope, projectId) })
    }
    const artifact = /^\/items\/([^/]+)\/(sources|download)$/.exec(route)
    if (!admin && artifact && method==='GET') {
      const id = parse(marketItemReferenceSchema,artifact[1])
      const version = params.has('version') ? boundedInteger(params.get('version'),0,1,2147483647) : undefined
      if (artifact[2]==='download') {
        const zip = await market.sourceSync.archive(actor,id,version)
        const kind = await market.installationKind(actor, id)
        await requireActiveSession()
        return sendArchive(response, id, zip, kind)
      }
      const files = await market.sourceSync.files(actor,id,version)
      return sendQuery(files)
    }

    const installation = /^\/items\/([^/]+)\/installation(?:\/(sources|refresh|download))?$/.exec(route)
    if (!admin && installation) {
      const id = parse(marketItemReferenceSchema, installation[1])
      const kind = await market.installationKind(actor, id)
      const installs = kind === 'plugin' ? market.pluginInstallations : market.skillInstallations
      const keys = method==='GET' && installation[2] === 'download' ? ['projectId','commit'] : ['projectId']
      if (params.size > keys.length || [...params.keys()].some(key => !keys.includes(key) || params.getAll(key).length!==1)) throw new HttpError('INVALID_INPUT', 400)
      const projectId = parse(projectIdSchema.optional(), params.get('projectId') ?? undefined)
      if (method === 'GET' && (installation[2] === 'sources' || installation[2] === 'download')) {
        const files = await installs.sources(actor, id, projectId)
        await requireActiveSession()
        if (installation[2]==='download') {
          if (params.has('commit') && parse(managedSkillCommitSchema,params.get('commit'))!==files.commit) {
            throw new HttpError('MARKET_INSTALLATION_CHANGED',409)
          }
          return sendArchive(response, id, installedZip(files), kind)
        }
        return success(response, files)
      }
      const refresh = method === 'POST' && installation[2] === 'refresh'
      if (!refresh && (installation[2] || (method !== 'PUT' && method !== 'DELETE'))) throw new HttpError('NOT_FOUND', 404)
      const body = Number(request.headers['content-length']) > 0 || request.headers['transfer-encoding']
        ? await readJson(request) : {}
      await requireActiveSession()
      if (method === 'DELETE') {
        const { expectedCommit } = parse(z.strictObject({ expectedCommit: managedSkillCommitSchema.optional() }), body)
        return success(response, { id: await installs.uninstall(actor, id, projectId, expectedCommit) })
      }
      const { replacementToken, expectedVersion } = parse(repositorySkillInstallSchema, body)
      const result = refresh ? await installs.refresh(actor, id, projectId, replacementToken, expectedVersion)
        : await installs.install(actor, id, projectId, replacementToken, expectedVersion)
      return success(response, result)
    }

    const item = /^\/items\/([^/]+)$/.exec(route)
    if (method === 'GET' && item) return sendQuery(await market.item(actor, parse(marketItemReferenceSchema, item[1]), admin, requiredKind))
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
      return success(response, await market.createItem(actor, input, requireActiveSession), 201)
    }
    if (admin && method === 'PATCH' && item) {
      const id = parse(marketItemReferenceSchema, item[1])
      const input = parse(cardPatch, await readJson(request))
      await requireActiveSession()
      return success(response, await market.updateItem(actor, id, input, requiredKind, requireActiveSession))
    }
    if (requiredKind && method === 'DELETE' && item) {
      const id = parse(marketItemIdSchema, item[1])
      const body = await readJson(request)
      const expected = requiredKind === 'plugin' ? parse(reviewedMarketPlugin, body) : parse(reviewedMarketSkill, body)
      await requireActiveSession()
      return success(response, { id: await market.deleteItem(actor, id, expected) })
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
