import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  continueSchema, idSchema, newConversationSchema, uploadAttachmentSchema, viewStateSchema,
  type FileRef,
} from '@agent-server/protocol'
import { z } from 'zod'
import type { AttachmentService } from '../../modules/attachments/ports/attachment-service.js'
import { expertInstruction, expertOptions } from '../../modules/turns/application/experts.js'
import type { Actor, ConversationRepository } from '../../modules/conversations/ports/conversation-repository.js'
import type { TurnRepository } from '../../modules/turns/ports/turn-repository.js'
import { boundedInteger, HttpError, idempotencyKey, readJson, success } from './boundary.js'
import { createEventStream } from './events.js'

type RouteContext = {
  store: ConversationRepository & TurnRepository
  attachments?: AttachmentService
  shutdown: AbortSignal
  pollMs: number
  onStop(turnId: string): void
}

const viewSchema = z.enum(['recent', 'pinned', 'project'])
const querySchema = z.string().trim().min(1).max(120)
const listCursorSchema = z.string().min(1).max(512)
const providerSchema = z.literal('codex')
const emptyObject = z.strictObject({})

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new HttpError('INVALID_INPUT', 400)
  return parsed.data
}

function checkedExpert(id?: string) {
  if (id && !expertInstruction(id)) throw new HttpError('EXPERT_UNAVAILABLE', 422)
}

export function createApi({ store, attachments, shutdown, pollMs, onStop }: RouteContext) {
  const stream = createEventStream(store, shutdown, pollMs)

  async function verifyFiles(actor: Actor, refs: FileRef[] | undefined) {
    if (!refs?.length) return
    if (!attachments) throw new HttpError('ATTACHMENT_NOT_READY', 422)
    await attachments.resolve(actor, refs)
  }

  return async function api(actor: Actor, url: URL, request: IncomingMessage, response: ServerResponse) {
    const path = url.pathname.slice('/api/v1'.length)
    const route = `${request.method} ${path}`
    const params = url.searchParams
    if (route === 'GET /home') {
      await store.authorize(actor)
      const [projects, pinned, recent] = await Promise.all([
        store.projects(actor), store.list(actor, { view: 'pinned', limit: 20 }), store.list(actor, { view: 'recent', limit: 20 }),
      ])
      return success(response, { projects, pinned: pinned.items, recent: recent.items })
    }
    if (route === 'GET /home/options') {
      parse(providerSchema, params.get('providerId') ?? 'codex')
      const projectId = parse(idSchema.nullable(), params.get('projectId'))
      await store.authorize(actor, projectId)
      return success(response, {
        providerId: 'codex', available: true, projects: await store.projects(actor), experts: expertOptions, plugins: [],
        capabilities: { files: Boolean(attachments), library: attachments?.canBrowseLibrary(actor) ?? false, plugins: false },
      })
    }
    if (route === 'GET /conversations' || route === 'GET /conversations/search') {
      const search = route.endsWith('/search')
      const view = parse(viewSchema, search ? 'recent' : params.get('view') ?? 'recent')
      const projectId = view === 'project' ? parse(idSchema, params.get('projectId')) : undefined
      const q = search ? parse(querySchema, params.get('q')) : undefined
      const cursor = parse(listCursorSchema.optional(), params.get('cursor') ?? undefined)
      const limit = boundedInteger(params.get('limit'), 20, 1, 100)
      await store.authorize(actor, projectId)
      return success(response, await store.list(actor, { view, projectId, q, cursor, limit }))
    }
    if (route === 'POST /conversations') {
      const key = idempotencyKey(request)
      const body = parse(newConversationSchema, await readJson(request))
      const result = await store.submit(actor, key, body, undefined, async () => {
        checkedExpert(body.defaultExpertId)
        if (body.pluginIds?.length) throw new HttpError('PLUGIN_UNAVAILABLE', 422)
        await verifyFiles(actor, body.fileRefs)
      })
      return success(response, result, 201)
    }
    if (route === 'GET /library/files') {
      await store.authorize(actor)
      if (!attachments?.canBrowseLibrary(actor)) throw new HttpError('CAPABILITY_UNAVAILABLE', 422)
      const q = parse(z.string().trim().max(120), params.get('q') ?? '')
      const cursor = parse(listCursorSchema.optional(), params.get('cursor') ?? undefined)
      const limit = boundedInteger(params.get('limit'), 20, 1, 100)
      return success(response, await attachments.list(actor, q, cursor, limit))
    }
    if (route === 'POST /attachments') {
      await store.authorize(actor)
      if (!attachments) throw new HttpError('CAPABILITY_UNAVAILABLE', 422)
      const input = parse(uploadAttachmentSchema, await readJson(request))
      return success(response, await attachments.upload(actor, input), 201)
    }

    const conversation = /^\/conversations\/([^/]+)(\/[^/]+(?:\/[^/]+\/[^/]+)?)?$/.exec(path)
    if (!conversation) throw new HttpError('NOT_FOUND', 404)
    const conversationId = parse(idSchema, conversation[1])
    const action = `${request.method} ${conversation[2] ?? ''}`
    if (action === 'GET ') {
      const limit = boundedInteger(params.get('limit'), 50, 1, 100)
      return success(response, await store.detail(actor, conversationId, limit))
    }
    if (action === 'GET /messages') {
      const before = parse(listCursorSchema.optional(), params.get('before') ?? undefined)
      const limit = boundedInteger(params.get('limit'), 50, 1, 100)
      return success(response, await store.messages(actor, conversationId, before, limit))
    }
    if (action === 'PATCH /view-state') {
      const input = parse(viewStateSchema, await readJson(request))
      return success(response, await store.viewState(actor, conversationId, input))
    }
    if (action === 'POST /turns') {
      const key = idempotencyKey(request)
      const input = parse(continueSchema, await readJson(request))
      const result = await store.submit(actor, key, input, conversationId, async () => {
        if (!('text' in input)) return
        checkedExpert(input.expertOverrideId)
        await verifyFiles(actor, input.fileRefs)
      })
      return success(response, result, 202)
    }
    if (action === 'GET /events') return stream(actor, conversationId, url, request, response)
    const stop = /^POST \/turns\/([^/]+)\/stop$/.exec(action)
    if (stop) {
      const turnId = parse(idSchema, stop[1])
      if (Number(request.headers['content-length']) > 0 || request.headers['transfer-encoding']) {
        parse(emptyObject, await readJson(request))
      }
      const turn = await store.stop(actor, conversationId, turnId)
      if (turn.status === 'stopping') onStop(turnId)
      return success(response, turn)
    }
    throw new HttpError('NOT_FOUND', 404)
  }
}
