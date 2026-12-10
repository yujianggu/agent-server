import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  addLibraryItemSchema, createLibrarySpaceSchema, idSchema, libraryItemTypeSchema, libraryUploadBase64Limit,
  libraryReferenceSchema, libraryViewSchema, updateLibraryOverviewSchema,
} from '@agent-server/protocol'
import { z } from 'zod'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { CatalogQuery, LibraryService } from '../../modules/library/service.js'
import { boundedInteger, HttpError, idempotencyKey, parse, readJson, success } from './boundary.js'

const cleanName = z.string().trim().min(1).max(80).refine((value) => !value.includes('\u0000'))
const renameSchema = z.strictObject({ name: cleanName })
const memberSchema = z.strictObject({ userId: idSchema })
const moveSchema = z.strictObject({ spaceId: libraryReferenceSchema.nullable(), fromSpaceId: libraryReferenceSchema.optional() })
const cursorSchema = z.string().min(1).max(2_048)
const querySchema = z.string().trim().max(120)
const typesSchema = z.array(libraryItemTypeSchema).max(libraryItemTypeSchema.options.length)
const prefixSchema = z.string().max(1_024).refine((value) => !value.includes('\u0000'))
const maxAddItemBodyBytes = libraryUploadBase64Limit + 4_096

function catalogQuery(params: URLSearchParams): CatalogQuery {
  const sourceId = params.get('sourceId')
  const spaceId = params.get('spaceId')
  const types = [...new Set(parse(typesSchema, params.getAll('type')))].sort()
  const q = params.get('q')
  const cursor = params.get('cursor')
  return {
    view: parse(libraryViewSchema, params.get('view') ?? 'all'),
    ...(sourceId === null ? {} : { sourceId: parse(libraryReferenceSchema, sourceId) }),
    ...(spaceId === null ? {} : { spaceId: parse(libraryReferenceSchema, spaceId) }),
    ...(types.length === 0 ? {} : { type: types.length === 1 ? types[0]! : types }),
    ...(q === null ? {} : { q: parse(querySchema, q) }),
    ...(cursor === null ? {} : { cursor: parse(cursorSchema, cursor) }),
    limit: boundedInteger(params.get('limit'), 25, 1, 100),
  }
}

function sendDownload(response: ServerResponse, { name, bytes }: { name: string; bytes: Uint8Array }) {
  const filename = encodeURIComponent(Buffer.from(name, 'utf8').toString('utf8')).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16)}`)
  response.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
    'Content-Length': bytes.byteLength,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(bytes)
}

export function createLibraryApi(library: LibraryService) {
  return async (actor: Actor, path: string, request: IncomingMessage, response: ServerResponse) => {
    const params = new URL(request.url ?? path, 'http://local.invalid').searchParams
    const route = `${request.method} ${path}`
    if (route === 'GET /library/sources') return success(response, await library.sources(actor))
    if (route === 'GET /library/members') return success(response, await library.members(actor, parse(libraryReferenceSchema, params.get('sourceId'))))
    if (route === 'POST /library/spaces') {
      const input = parse(createLibrarySpaceSchema, await readJson(request))
      return success(response, await library.createSpace(actor, idempotencyKey(request), input), 201)
    }
    if (route === 'GET /library/files') return success(response, await library.files(actor, catalogQuery(params)))
    if (route === 'POST /library/files') {
      const key = idempotencyKey(request)
      const input = parse(addLibraryItemSchema, await readJson(request, maxAddItemBodyBytes))
      return success(response, await library.addItem(actor, key, input), 201)
    }
    const browse = /^GET \/library\/sources\/([^/]+)(\/objects)?$/.exec(route)
    if (browse) {
      const id = parse(libraryReferenceSchema, browse[1])
      if (!browse[2]) return success(response, await library.source(actor, id))
      const prefix = parse(prefixSchema.optional(), params.get('prefix') ?? undefined)
      const cursor = parse(cursorSchema.optional(), params.get('cursor') ?? undefined)
      return success(response, await library.objects(actor, id, prefix, cursor))
    }
    const space = /^\/library\/spaces\/([^/]+)(\/overview|\/members)?$/.exec(path)
    if (space) return spaceRequest(actor, parse(libraryReferenceSchema, space[1]), `${request.method} ${space[2] ?? ''}`, request, response, params)

    const file = /^\/library\/files\/([^/]+)(\/preview|\/download|\/space|\/open)?$/.exec(path)
    if (file) {
      const id = parse(libraryReferenceSchema, file[1])
      const operation = `${request.method} ${file[2] ?? ''}`
      if (operation === 'GET ') return success(response, await library.item(actor, id))
      if (operation === 'GET /preview') return success(response, await library.preview(actor, id))
      if (operation === 'GET /download') return sendDownload(response, await library.download(actor, id))
      if (operation === 'POST /open') return success(response, await library.recordOpen(actor, id))
      if (operation === 'PATCH /space') {
        const input = parse(moveSchema, await readJson(request))
        return success(response, await library.move(actor, id, input.spaceId, input.fromSpaceId))
      }
    }
    throw new HttpError('NOT_FOUND', 404)
  }

  async function spaceRequest(actor: Actor, id: string, operation: string, request: IncomingMessage, response: ServerResponse, params: URLSearchParams) {
    if (operation === 'GET ') return success(response, await library.space(actor, id))
    if (operation === 'PATCH ') {
      const { name } = parse(renameSchema, await readJson(request))
      return success(response, await library.renameSpace(actor, id, name))
    }
    if (operation === 'DELETE ') return success(response, await library.archiveSpace(actor, id))
    if (operation === 'PATCH /overview') {
      const input = parse(updateLibraryOverviewSchema, await readJson(request))
      return success(response, await library.updateOverview(actor, id, input))
    }
    if (operation === 'POST /members') {
      const { userId } = parse(memberSchema, await readJson(request))
      return success(response, await library.addMember(actor, id, userId))
    }
    if (operation === 'DELETE /members') return success(response, await library.removeMember(actor, id, parse(idSchema, params.get('userId'))))
    throw new HttpError('NOT_FOUND', 404)
  }
}
