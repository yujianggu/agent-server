import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  managedSkillApprovalSchema, managedSkillCommitSchema, managedSkillCreateSchema, managedSkillIdSchema, managedSkillInstallSchema, managedSkillJsonBytes,
  managedSkillPublishSchema, managedSkillSaveSourcesSchema, managedSkillSourcesViewSchema, managedSkillUpdateSchema,
  marketCategorySchema, type ManagedSkill,
} from '@agent-server/protocol'
import { z } from 'zod'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { createManagedSkillService, type ManagedSkills } from '../../modules/managed-skills/service.js'
import { boundedInteger, HttpError, parse, readJson, success } from './boundary.js'

function publicSkill({ id, name, summary, icon, authorName }: ManagedSkill): ManagedSkill {
  return { id, name, summary, icon, authorName }
}

export function createManagedSkillApi(options?: ManagedSkills) {
  const services = options && createManagedSkillService(options)

  return async (actor: Actor, path: string, query: URLSearchParams, request: IncomingMessage, response: ServerResponse,
    requireActiveSession: () => Promise<void>) => {
    const method = request.method
    if (method === 'GET' && path === '/skills/market' && !options) {
      return success(response, { items: [], categories: [], nextCursor: null, available: false })
    }
    if (!options || !services) throw new HttpError('CAPABILITY_UNAVAILABLE', 503)
    const { repository } = options

    if (method === 'GET' && path === '/skills/mine') {
      return success(response, { items: (await repository.mine(actor)).map(publicSkill) })
    }
    if (method === 'GET' && path === '/skills/installations') {
      return success(response, { items: await repository.installations(actor) })
    }
    if (method === 'GET' && path === '/skills/market') {
      const q = parse(z.string().trim().min(1).max(120).optional(), query.get('q') || undefined)
      const category = parse(marketCategorySchema.optional(), query.get('category') || undefined)
      const cursor = parse(z.string().min(1).max(512).optional(), query.get('cursor') ?? undefined)
      const limit = boundedInteger(query.get('limit'), 24, 1, 100)
      return success(response, { ...await repository.catalog(actor, { q, category, cursor, limit }), available: true })
    }
    if (method === 'POST' && path === '/skills') {
      const input = parse(managedSkillCreateSchema, await readJson(request))
      await requireActiveSession()
      return success(response, publicSkill(await repository.create(actor, input)), 201)
    }

    const resource = /^\/skills\/([^/]+)(?:\/(detail|sources|versions|publication|installation|trial-package))?$/.exec(path)
    if (!resource) throw new HttpError('NOT_FOUND', 404)
    const id = parse(managedSkillIdSchema, resource[1])
    const action = resource[2]
    if (method === 'GET' && action === 'detail') {
      const skill = await repository.owned(actor, id)
      const [versions, published, installation] = await Promise.all([
        repository.versions(actor, id), repository.publication(actor, id), repository.installation(actor, id),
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
      return success(response, await services.sources(actor, id, view, version))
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
      const input = parse(managedSkillPublishSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await services.publish(actor, id, input))
    }
    if (method === 'DELETE' && action === 'publication') {
      await requireActiveSession()
      await repository.unlist(actor, id)
      return success(response, { id })
    }
    if (method === 'PUT' && action === 'installation') {
      const input = parse(managedSkillInstallSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await repository.install(actor, id, input))
    }
    if (method === 'DELETE' && action === 'installation') {
      await requireActiveSession()
      await repository.uninstall(actor, id)
      return success(response, { id })
    }
    throw new HttpError('NOT_FOUND', 404)
  }
}
