import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  managedPackageVersionInstallSchema, managedPackageVersionPublishSchema, managedPluginCreateSchema, projectIdSchema,
  managedSkillApprovalSchema, managedSkillCommitSchema, managedSkillCreateSchema, managedSkillIdSchema, managedSkillInstallSchema, managedSkillJsonBytes,
  managedSkillPublishSchema, managedSkillSaveSourcesSchema, managedSkillSourcesViewSchema, managedSkillUpdateSchema,
  marketCategorySchema, type ManagedSkill,
} from '@agent-server/protocol'
import { z } from 'zod'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { createManagedPluginService } from '../../modules/managed-plugins/service.js'
import { createManagedSkillService, type ListSystemSkillInstallations, type ManagedSkills } from '../../modules/managed-skills/service.js'
import { boundedInteger, HttpError, parse, readJson, success } from './boundary.js'

function publicSkill({ id, name, summary, icon, authorName }: ManagedSkill): ManagedSkill {
  return { id, name, summary, icon, authorName }
}

function installationProject(collection: 'skills' | 'plugins', path: string, method: string | undefined, query: URLSearchParams) {
  if (!query.has('projectId')) return undefined
  if (collection !== 'skills' || query.getAll('projectId').length !== 1) throw new HttpError('INVALID_INPUT', 400)
  const resource = /^\/skills\/[^/]+\/(detail|sources|installation)$/.exec(path)?.[1]
  const scoped = method === 'GET'
    ? path === '/skills/installations' || path === '/skills/market' || resource === 'detail'
      || (resource === 'sources' && query.get('view') === 'installed')
    : (method === 'PUT' || method === 'DELETE') && resource === 'installation'
  if (!scoped) throw new HttpError('INVALID_INPUT', 400)
  return parse(projectIdSchema, query.get('projectId'))
}

export function createManagedSkillApi(options: ManagedSkills | undefined, collection: 'skills' | 'plugins', listSystem?: ListSystemSkillInstallations) {
  const services = options && (collection === 'skills' ? createManagedSkillService(options) : createManagedPluginService(options))
  const createSchema = collection === 'skills' ? managedSkillCreateSchema : managedPluginCreateSchema
  const root = `/${collection}`

  return async (actor: Actor, path: string, query: URLSearchParams, request: IncomingMessage, response: ServerResponse,
    requireActiveSession: () => Promise<void>) => {
    const method = request.method
    if (query.has('scope')) {
      if (collection !== 'skills' || method !== 'GET' || path !== '/skills/installations' || query.size !== 1) {
        throw new HttpError('INVALID_INPUT', 400)
      }
      const scope = query.get('scope')
      if (scope === 'system' && listSystem) return success(response, { items: await listSystem(actor) })
      if (scope !== 'project') throw new HttpError('INVALID_INPUT', 400)
      if (!options) throw new HttpError('CAPABILITY_UNAVAILABLE', 503)
      return success(response, { items: await options.repository.projectInstallations(actor) })
    }
    if ((method === 'PUT' || method === 'DELETE') && path.endsWith('/installation') && [...query.keys()].some(key => key !== 'projectId')) {
      throw new HttpError('INVALID_INPUT', 400)
    }
    const projectId = installationProject(collection, path, method, query)
    if (method === 'GET' && path === `${root}/market` && !options) {
      return success(response, { items: [], categories: [], nextCursor: null, available: false })
    }
    if (method === 'GET' && collection === 'plugins' && path === `${root}/installations` && !options) {
      return success(response, { items: [] })
    }
    if (!options || !services) throw new HttpError('CAPABILITY_UNAVAILABLE', 503)
    const { repository } = options

    if (method === 'GET' && collection === 'skills' && path === '/skills/market/categories') {
      return success(response, { items: await repository.marketCategories(actor) })
    }
    if (method === 'GET' && path === `${root}/mine`) {
      return success(response, { items: (await repository.mine(actor)).map(publicSkill) })
    }
    if (method === 'GET' && path === `${root}/installations`) {
      return success(response, { items: await repository.installations(actor, projectId) })
    }
    if (method === 'GET' && path === `${root}/market`) {
      const q = parse(z.string().trim().min(1).max(120).optional(), query.get('q') || undefined)
      const category = parse(marketCategorySchema.optional(), query.get('category') || undefined)
      const cursor = parse(z.string().min(1).max(512).optional(), query.get('cursor') ?? undefined)
      const limit = boundedInteger(query.get('limit'), 24, 1, 100)
      return success(response, { ...await repository.catalog(actor, { q, category, cursor, limit, projectId }), available: true })
    }
    if (method === 'POST' && path === root) {
      const input = parse(createSchema, await readJson(request))
      await requireActiveSession()
      return success(response, publicSkill(await repository.create(actor, input)), 201)
    }

    const resource = /^\/([^/]+)(?:\/(detail|sources|versions|publication|installation|trial-package))?$/.exec(path.slice(root.length))
    if (!resource) throw new HttpError('NOT_FOUND', 404)
    const id = parse(managedSkillIdSchema, resource[1])
    const action = resource[2]
    if (method === 'GET' && action === 'detail') {
      const skill = await repository.owned(actor, id)
      const [versions, published, installation] = await Promise.all([
        repository.versions(actor, id), repository.publication(actor, id), repository.installation(actor, id, projectId),
      ])
      return success(response, { skill: publicSkill(skill), versions, published, installation })
    }
    if (method === 'GET' && action === 'trial-package') {
      const commit = parse(managedSkillCommitSchema, query.get('commit'))
      const archive = await services.trialPackage(actor, id, commit)
      await requireActiveSession()
      response.writeHead(200, {
        'Content-Type': 'application/zip', 'Cache-Control': 'private, no-store',
        'Content-Disposition': `attachment; filename="${id}-${commit.slice(0, 12)}.zip"`,
        'Content-Length': archive.length, 'X-Content-Type-Options': 'nosniff',
      })
      return response.end(archive)
    }
    if (method === 'GET' && action === 'sources') {
      const view = parse(managedSkillSourcesViewSchema, query.get('view') ?? 'draft')
      const version = query.has('version') ? boundedInteger(query.get('version'), 0, 1, 2_147_483_647) : undefined
      const sources = await services.sources(actor, id, view, version, projectId)
      if (projectId) await requireActiveSession()
      return success(response, sources)
    }
    if (method === 'PATCH' && !action) {
      const input = parse(managedSkillUpdateSchema, await readJson(request))
      await requireActiveSession()
      return success(response, publicSkill(await repository.update(actor, id, input)))
    }
    if (method === 'DELETE' && !action) {
      await requireActiveSession()
      await repository.remove(actor, id)
      return success(response, { id })
    }
    if (method === 'PUT' && action === 'sources') {
      await repository.owned(actor, id)
      const input = parse(managedSkillSaveSourcesSchema, await readJson(request, managedSkillJsonBytes))
      await requireActiveSession()
      return success(response, await services.saveSources(actor, id, input))
    }
    if (method === 'POST' && action === 'versions') {
      const input = parse(managedSkillApprovalSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await services.approve(actor, id, input), 201)
    }
    if (method === 'PUT' && action === 'publication') {
      const body = await readJson(request)
      const input = collection === 'skills' ? parse(managedSkillPublishSchema, body) : parse(managedPackageVersionPublishSchema, body)
      await requireActiveSession()
      return success(response, await services.publish(actor, id, input))
    }
    if (method === 'DELETE' && action === 'publication') {
      await requireActiveSession()
      await repository.unlist(actor, id)
      return success(response, { id })
    }
    if (method === 'PUT' && action === 'installation') {
      const input = parse(collection === 'skills' ? managedSkillInstallSchema : managedPackageVersionInstallSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await services.install(actor, id, input, projectId))
    }
    if (method === 'DELETE' && action === 'installation') {
      if (Number(request.headers['content-length']) > 0 || request.headers['transfer-encoding']) {
        parse(z.strictObject({}), await readJson(request))
      }
      await requireActiveSession()
      await repository.uninstall(actor, id, projectId)
      return success(response, { id })
    }
    throw new HttpError('NOT_FOUND', 404)
  }
}
