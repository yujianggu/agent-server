import type { IncomingMessage, ServerResponse } from 'node:http'
import { adminProjectStatusSchema, projectIdSchema } from '@agent-server/protocol'
import { z } from 'zod'
import type { AdminProjectQueries } from '../../adapters/persistence/admin-projects.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { boundedInteger, HttpError, parse, success } from './boundary.js'

export type AdminProjects = Pick<AdminProjectQueries, 'list' | 'detail'>

const root = '/admin/projects'
const listParameters = new Set(['keyword', 'status', 'page', 'pageSize'])
const keywordSchema = z.string().trim().max(120).refine(keyword => !keyword.includes('\0'))

export function createAdminProjectApi(repository: AdminProjects) {
  return async (actor: Actor, path: string, params: URLSearchParams, request: IncomingMessage, response: ServerResponse,
    requireAdmin: () => Promise<void>) => {
    if (request.method !== 'GET') throw new HttpError('NOT_FOUND', 404)
    if (path === root) {
      for (const key of params.keys()) {
        if (!listParameters.has(key) || params.getAll(key).length !== 1) throw new HttpError('INVALID_INPUT', 400)
      }
      const projects = await repository.list(actor, {
        keyword: parse(keywordSchema, params.get('keyword') ?? ''),
        status: parse(adminProjectStatusSchema, params.get('status') ?? 'active'),
        page: boundedInteger(params.get('page'), 1, 1, 1_000_000),
        pageSize: boundedInteger(params.get('pageSize'), 10, 1, 100),
      })
      await requireAdmin()
      return success(response, projects)
    }
    const match = /^\/admin\/projects\/([^/]+)$/.exec(path)
    if (!match) throw new HttpError('NOT_FOUND', 404)
    if (params.size) throw new HttpError('INVALID_INPUT', 400)
    const project = await repository.detail(actor, parse(projectIdSchema, match[1]))
    await requireAdmin()
    return success(response, project)
  }
}
