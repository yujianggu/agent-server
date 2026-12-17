import type { IncomingMessage, ServerResponse } from 'node:http'
import { managedSkillCommitSchema, marketItemIdSchema, marketSourceCodeSchema,
  systemSkillDeleteSchema, systemSkillPutSchema } from '@agent-server/protocol'
import { z } from 'zod'
import type { SystemSkillService } from '../../adapters/persistence/system-skills.js'
import type { Actor } from '../../adapters/persistence/model.js'
import { boundedInteger, HttpError, parse, readJson, success } from './boundary.js'

const files = z.union([
  z.strictObject({ revision: z.uuid() }),
  z.strictObject({ itemId: marketItemIdSchema, commit: managedSkillCommitSchema }),
])
const filters = z.strictObject({
  view: z.enum(['installed', 'market']).default('installed'),
  keyword: z.string().trim().max(120).refine(value => !value.includes('\0')).default(''),
  sourceCode: marketSourceCodeSchema.optional(),
  status: z.enum(['all', 'available', 'installed', 'upgrade']).default('all'),
  page: z.string().optional(), pageSize: z.string().optional(),
})

function directory(params: URLSearchParams) {
  if (params.has('itemIds')) {
    if (params.size !== 1) throw new HttpError('INVALID_INPUT', 400)
    const itemIds = parse(z.array(marketItemIdSchema).min(1).max(100), params.get('itemIds')!.split(','))
    return { ...filters.parse({}), itemIds, page: 1, pageSize: itemIds.length }
  }
  const query = parse(filters, Object.fromEntries(params))
  return { ...query, page: boundedInteger(params.get('page'), 1, 1, 1_000_000),
    pageSize: boundedInteger(params.get('pageSize'), 10, 1, 100) }
}

export async function systemSkillsApi(service: SystemSkillService, actor: Actor, path: string, params: URLSearchParams,
  request: IncomingMessage, response: ServerResponse, requireAdmin: () => Promise<void>) {
  if (new Set(params.keys()).size !== params.size) throw new HttpError('INVALID_INPUT', 400)
  if (request.method === 'GET') {
    const data = path.endsWith('/files') ? await service.files(actor, parse(files, Object.fromEntries(params)))
      : await service.list(actor, directory(params))
    await requireAdmin()
    return success(response, data)
  }
  if (path.endsWith('/files') || !['PUT', 'DELETE'].includes(request.method ?? '')) throw new HttpError('NOT_FOUND', 404)
  if (params.size) throw new HttpError('INVALID_INPUT', 400)
  const body = await readJson(request, 16 * 1024)
  await requireAdmin()
  if (request.method === 'PUT') await service.put(actor, parse(systemSkillPutSchema, body), requireAdmin)
  else await service.remove(actor, parse(systemSkillDeleteSchema, body))
  return success(response, { ok: true })
}
