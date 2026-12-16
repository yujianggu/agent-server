import type { IncomingMessage, ServerResponse } from 'node:http'
import { zipSync, type Zippable } from 'fflate'
import {
  marketItemIdSchema,
  marketSkillCodeSchema,
  marketSourceCodeSchema,
  marketSyncStartSchema,
  marketSyncStatusSchema,
  type ManagedSkillSources,
} from '@agent-server/protocol'
import { z } from 'zod'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { MarketplaceRepository } from '../../modules/marketplace/marketplace-repository.js'
import { boundedInteger, HttpError, parse, readJson, success } from './boundary.js'

export function sendArchive(response: ServerResponse, id: string, archive: Uint8Array, kind: 'skill' | 'plugin' = 'skill') {
  response.writeHead(200, {
    'Content-Type': 'application/zip',
    'Cache-Control': 'private, no-store',
    'Content-Disposition': 'attachment; filename="' + kind + '-' + id + '.zip"',
    'Content-Length': archive.length,
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(archive)
}

export function installedZip(files: ManagedSkillSources) {
  const entries: Zippable = Object.create(null)
  for (const directory of files.directories) entries[directory + '/'] = new Uint8Array()
  for (const file of files.files) {
    entries[file.path] = [
      Buffer.from(file.content, 'base64'),
      { os: 3, attrs: (file.executable ? 0o100755 : 0o100644) << 16 },
    ]
  }
  return zipSync(entries, { level: 0 })
}

function decodeCode(segment: string) {
  try {
    return parse(marketSkillCodeSchema, decodeURIComponent(segment))
  } catch {
    throw new HttpError('INVALID_INPUT', 400)
  }
}

export async function sourceSyncApi(
  sync: MarketplaceRepository['sourceSync'],
  actor: Actor,
  route: string,
  params: URLSearchParams,
  request: IncomingMessage,
  response: ServerResponse,
  requireAdmin: () => Promise<void>
) {
  const preview = /^\/sources\/([^/]+)\/items\/([^/]+)\/sources$/.exec(route)
  if (preview && request.method === 'GET') {
    await requireAdmin()
    const source = parse(marketSourceCodeSchema, preview[1])
    const item = parse(marketItemIdSchema, preview[2])
    if (params.size !== 1 || !params.has('version')) throw new HttpError('INVALID_INPUT', 400)
    const version = boundedInteger(params.get('version'), 0, 1, 2147483647)
    const files = await sync.preview(actor, source, item, version)
    await requireAdmin()
    return success(response, files)
  }
  const match = /^\/sources\/([^/]+)\/(sync-tasks|exclusions)(?:\/([^/]+)(\/retry)?)?$/.exec(route)
  if (!match) throw new HttpError('NOT_FOUND', 404)
  const code = parse(marketSourceCodeSchema, match[1])
  const id = match[3]
  const method = request.method
  await requireAdmin()
  if (match[2] === 'exclusions' && !match[4]) {
    if (method === 'GET' && !id) return success(response, await sync.exclusions(actor, code))
    if (method === 'POST' && !id) {
      const input = parse(
        z.strictObject({ skillCode: marketSkillCodeSchema, reason: z.string().trim().max(500).optional() }),
        await readJson(request)
      )
      return success(response, await sync.exclude(actor, code, input.skillCode, input.reason))
    }
    if (method === 'DELETE') {
      const target = id ? decodeCode(id) : parse(marketSkillCodeSchema, params.get('skillCode'))
      return success(response, await sync.include(actor, code, target))
    }
    throw new HttpError('NOT_FOUND', 404)
  }
  if (match[2] !== 'sync-tasks') throw new HttpError('NOT_FOUND', 404)
  const taskId = id ? parse(marketItemIdSchema, id) : undefined
  if (method === 'GET' && !match[4]) {
    if (taskId) return success(response, await sync.record(actor, code, taskId))
    const filter = parse(
      z.object({
        operator: z.string().trim().max(64).optional(),
        status: marketSyncStatusSchema.optional(),
        from: z.coerce.date().optional(),
        to: z.coerce.date().optional(),
      }),
      Object.fromEntries(params)
    )
    if (filter.from && filter.to && filter.from > filter.to) throw new HttpError('INVALID_INPUT', 400)
    return success(
      response,
      await sync.history(actor, code, {
        ...filter,
        page: boundedInteger(params.get('page'), 1, 1, 1000000),
        limit: boundedInteger(params.get('limit'), 20, 1, 100),
      })
    )
  }
  if (method === 'POST' && (!taskId || match[4])) {
    const body = Number(request.headers['content-length']) > 0 || request.headers['transfer-encoding']
      ? await readJson(request) : {}
    if (taskId) parse(z.strictObject({}), body)
    const { force } = parse(marketSyncStartSchema, body)
    return success(response, await sync.enqueue(actor, code, taskId, force), 202)
  }
  throw new HttpError('NOT_FOUND', 404)
}
