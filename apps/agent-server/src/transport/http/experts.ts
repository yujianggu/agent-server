import type { IncomingMessage, ServerResponse } from 'node:http'
import { expertFolderInputSchema, expertInputSchema, expertPinSchema, expertUpdateSchema, idSchema, type ExpertInput } from '@agent-server/protocol'
import type { Actor, ConversationRepository } from '../../modules/conversations/ports/conversation-repository.js'
import type { ExpertCapabilityCatalog } from '../../modules/experts/application/capabilities.js'
import type { ExpertRepository } from '../../modules/experts/ports/expert-repository.js'
import { HttpError, idempotencyKey, parse, readJson, success } from './boundary.js'

export function createExpertApi(
  experts: ExpertRepository,
  capabilities: ExpertCapabilityCatalog,
  access: Pick<ConversationRepository, 'authorize'>,
) {
  async function validateBindings(actor: Actor, input: Pick<ExpertInput, 'skillIds' | 'pluginIds'>) {
    const skillIds = input.skillIds ?? []
    const pluginIds = input.pluginIds ?? []
    if (skillIds.length || pluginIds.length) await capabilities.resolve(actor, { skillIds, pluginIds })
  }

  return async (actor: Actor, path: string, request: IncomingMessage, response: ServerResponse) => {
    const method = request.method
    if (path === '/experts' && method === 'GET') return success(response, await experts.list(actor))
    if (path === '/experts' && method === 'POST') {
      const input = parse(expertInputSchema, await readJson(request))
      const key = request.headers['idempotency-key'] === undefined ? undefined : idempotencyKey(request)
      return success(response, await experts.create(actor, input, key, () => validateBindings(actor, input)), 201)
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
    if (folderId && method === 'DELETE') return success(response, await experts.removeFolder(actor, parse(idSchema, folderId)))
    if (folderId && method === 'PATCH') {
      const id = parse(idSchema, folderId)
      const input = parse(expertFolderInputSchema, await readJson(request))
      return success(response, await experts.renameFolder(actor, id, input))
    }
    const match = /^\/experts\/([^/]+)(\/pin)?$/.exec(path)
    if (!match) throw new HttpError('NOT_FOUND', 404)
    const id = parse(idSchema, match[1])
    if (match[2]) {
      if (method !== 'PATCH') throw new HttpError('NOT_FOUND', 404)
      const { pinned } = parse(expertPinSchema, await readJson(request))
      return success(response, await experts.pin(actor, id, pinned))
    }
    if (method === 'GET') return success(response, await experts.detail(actor, id))
    if (method === 'DELETE') return success(response, await experts.remove(actor, id))
    if (method === 'PATCH') {
      const input = parse(expertUpdateSchema, await readJson(request))
      return success(response, await experts.update(actor, id, input, (bindings) => validateBindings(actor, bindings)))
    }
    throw new HttpError('NOT_FOUND', 404)
  }
}
