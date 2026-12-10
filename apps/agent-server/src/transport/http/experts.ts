import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  expertAvailabilityInputSchema, expertFolderInputSchema, expertFolderReferenceSchema, expertFolderUpdateSchema, expertIdSchema, expertInputSchema,
  expertInstallationInputSchema, expertMarketClassificationInputSchema, expertPinSchema, expertPublicationInputSchema, expertShareInputSchema,
  expertUpdateSchema, type ExpertInput, type ExpertMarketEntry,
} from '@agent-server/protocol'
import type { Actor, ConversationRepository } from '../../modules/conversations/ports/conversation-repository.js'
import type { ExpertCapabilityCatalog } from '../../modules/experts/application/capabilities.js'
import type { ExpertRepository, ValidateExpertBindings } from '../../modules/experts/ports/expert-repository.js'
import { ServiceError } from '../../service-error.js'
import { HttpError, idempotencyKey, parse, readJson, success } from './boundary.js'

function visibleBindingNames(ids: readonly string[], names: ReadonlyMap<string, string>) {
  const visible = ids.map(id => names.get(id)).filter(name => name !== undefined)
  return [...new Set(visible)]
}

export function createExpertApi(
  experts: ExpertRepository,
  capabilities: ExpertCapabilityCatalog,
  access: Pick<ConversationRepository, 'authorize'>,
) {
  async function prepareValidation(actor: Actor) {
    const prepared = await capabilities.prepareValidation?.(actor)
    return async ({ skillIds = [], pluginIds = [] }: Pick<ExpertInput, 'skillIds' | 'pluginIds'>) => {
      if (!skillIds.length && !pluginIds.length) return
      if (prepared) await prepared({ skillIds, pluginIds })
      else await capabilities.resolve(actor, { skillIds, pluginIds })
    }
  }

  async function marketEntries(actor: Actor, expertId?: string): Promise<ExpertMarketEntry[]> {
    const listings = await experts.listMarket(actor, expertId)
    const boundSkills = listings.flatMap(entry => entry.skillIds)
    const boundPlugins = listings.flatMap(entry => entry.pluginIds)
    const catalog = boundSkills.length || boundPlugins.length
      ? await capabilities.list(actor, { skillIds: boundSkills, pluginIds: boundPlugins }).catch(error => {
        if (error instanceof ServiceError && error.code === 'EXPERT_CAPABILITY_UNAVAILABLE') return null
        throw error
      })
      : { skills: [], plugins: [] }
    const skills = new Map(catalog?.skills.map(({ id, name }) => [id, name]))
    const plugins = new Map(catalog?.plugins.map(({ id, name }) => [id, name]))
    return listings.map(({ skillIds, pluginIds, ...entry }) => ({
      ...entry,
      capabilities: catalog && { skills: visibleBindingNames(skillIds, skills), plugins: visibleBindingNames(pluginIds, plugins) },
    }))
  }

  return async (actor: Actor, path: string, request: IncomingMessage, response: ServerResponse) => {
    const method = request.method
    if (path === '/experts' && method === 'GET') return success(response, await experts.list(actor))
    if (path === '/experts/market' && method === 'GET') return success(response, await marketEntries(actor))
    if (path === '/experts/market/taxonomy' && method === 'GET') return success(response, await experts.marketTaxonomy(actor))
    const marketId = /^\/experts\/market\/([^/]+)$/.exec(path)?.[1]
    if (marketId && method === 'GET') {
      const [entry] = await marketEntries(actor, parse(expertIdSchema, marketId))
      if (!entry) throw new HttpError('NOT_FOUND', 404)
      return success(response, entry)
    }
    if (path === '/experts' && method === 'POST') {
      const input = parse(expertInputSchema, await readJson(request))
      const key = request.headers['idempotency-key'] === undefined ? undefined : idempotencyKey(request)
      const verify = input.skillIds?.length || input.pluginIds?.length ? await prepareValidation(actor) : undefined
      return success(response, await experts.create(actor, input, key, verify && (() => verify(input))), 201)
    }
    if (path === '/experts/capabilities' && method === 'GET') {
      await access.authorize(actor)
      return success(response, await capabilities.list(actor))
    }
    if (path === '/experts/folders' && method === 'GET') return success(response, await experts.listFolders(actor))
    if (path === '/experts/folders' && method === 'POST') {
      const input = parse(expertFolderInputSchema, await readJson(request))
      return success(response, await experts.createFolder(actor, input), 201)
    }
    const folderId = /^\/experts\/folders\/([^/]+)$/.exec(path)?.[1]
    if (folderId && method === 'GET') return success(response, await experts.detailFolder(actor, parse(expertFolderReferenceSchema, folderId)))
    if (folderId && method === 'DELETE') return success(response, await experts.removeFolder(actor, parse(expertFolderReferenceSchema, folderId)))
    if (folderId && method === 'PATCH') {
      const id = parse(expertFolderReferenceSchema, folderId)
      const input = parse(expertFolderUpdateSchema, await readJson(request))
      return success(response, await experts.renameFolder(actor, id, input))
    }
    const match = /^\/experts\/([^/]+)(?:\/(pin|shares|publication(?:\/classification)?|installation|disable-impact|availability))?$/.exec(path)
    if (!match) throw new HttpError('NOT_FOUND', 404)
    const id = parse(expertIdSchema, match[1])
    const action = match[2]
    const verify = (): Promise<ValidateExpertBindings> => prepareValidation(actor)
    switch (`${method} ${action ?? ''}`) {
      case 'PATCH pin': {
        const { pinned } = parse(expertPinSchema, await readJson(request))
        return success(response, await experts.pin(actor, id, pinned))
      }
      case 'GET shares':
        return success(response, await experts.shares(actor, id))
      case 'PATCH shares':
        return success(response, await experts.setShare(actor, id, parse(expertShareInputSchema, await readJson(request))))
      case 'GET publication':
        return success(response, await experts.publication(actor, id))
      case 'PATCH publication':
        return success(response, await experts.setPublication(actor, id, parse(expertPublicationInputSchema, await readJson(request)), await verify()))
      case 'PATCH publication/classification': {
        const { categoryId } = parse(expertMarketClassificationInputSchema, await readJson(request))
        return success(response, await experts.classifyPublication(actor, id, categoryId))
      }
      case 'PATCH installation':
        return success(response, await experts.setInstallation(actor, id, parse(expertInstallationInputSchema, await readJson(request)), await verify()))
      case 'GET disable-impact':
        return success(response, await experts.disableImpact(actor, id))
      case 'PATCH availability': {
        const { enabled, reason } = parse(expertAvailabilityInputSchema, await readJson(request))
        return success(response, await experts.update(actor, id, { enabled }, enabled ? await verify() : undefined, reason))
      }
      case 'GET ':
        return success(response, await experts.detail(actor, id))
      case 'DELETE ':
        return success(response, await experts.remove(actor, id))
      case 'PATCH ': {
        const patch = parse(expertUpdateSchema, await readJson(request))
        return success(response, await experts.update(actor, id, patch, patch.skillIds || patch.pluginIds || patch.enabled ? await verify() : undefined))
      }
      default:
        throw new HttpError('NOT_FOUND', 404)
    }
  }
}
