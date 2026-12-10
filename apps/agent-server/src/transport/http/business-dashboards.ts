import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  businessDashboardCreateReportInputSchema, businessDashboardFolderInputSchema,
  businessDashboardPinInputSchema, businessDashboardReportInputSchema,
  dashboardReferenceSchema,
} from '@agent-server/protocol'
import type { BusinessDashboardRepository } from '../../modules/business-dashboards/repository.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { HttpError, idempotencyKey, parse, readJson, success } from './boundary.js'

export function createBusinessDashboardApi(repository: BusinessDashboardRepository, adminIds: readonly string[] = [], publicOrigin?: string) {
  const admins = new Set(adminIds)
  const applicationOrigin = publicOrigin ? new URL(publicOrigin).origin : undefined
  return async (actor: Actor, path: string, request: IncomingMessage, response: ServerResponse, requireActiveSession: () => Promise<void>) => {
    const { method } = request
    const canManage = admins.has(actor.userId)
    if (method === 'GET' && path === '/business-dashboards') {
      return success(response, { canManage, ...await repository.list(actor) })
    }
    const pinRoute = /^\/business-dashboards\/reports\/([^/]+)\/pin$/.exec(path)
    if (method === 'PUT' && pinRoute) {
      const id = parse(dashboardReferenceSchema, pinRoute[1])
      const { pinned } = parse(businessDashboardPinInputSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await repository.pin(actor, id, pinned))
    }

    const resource = /^\/business-dashboards\/(folders|reports)(?:\/([^/]+))?$/.exec(path)
    const idPath = resource?.[2]
    if (method === 'GET' && resource?.[1] === 'reports' && idPath) {
      const id = parse(dashboardReferenceSchema, idPath)
      return success(response, { id: await repository.resolveReportId(actor, id) })
    }
    const creation = method === 'POST' && !idPath
    if (!resource || (!creation && !(idPath && (method === 'PUT' || method === 'DELETE')))) {
      throw new HttpError('NOT_FOUND', 404)
    }
    const folder = resource[1] === 'folders'
    if (!canManage && (folder || !creation)) throw new HttpError('FORBIDDEN', 403)
    const id = idPath === undefined ? undefined : parse(dashboardReferenceSchema, idPath)
    if (method === 'DELETE' && id) {
      await requireActiveSession()
      const removed = folder ? await repository.removeFolder(actor, id) : await repository.removeReport(actor, id)
      return success(response, { id: removed })
    }

    const body = await readJson(request)
    const target = id ? { id } : { key: idempotencyKey(request) }
    const status = creation ? 201 : 200
    if (folder) {
      const input = parse(businessDashboardFolderInputSchema, body)
      await requireActiveSession()
      return success(response, await repository.saveFolder(actor, input, target), status)
    }

    const input = parse(creation ? businessDashboardCreateReportInputSchema : businessDashboardReportInputSchema, body)
    if (new URL(input.embedUrl).origin === applicationOrigin) throw new HttpError('DASHBOARD_INVALID_EMBED_URL', 400)
    await requireActiveSession()
    return success(response, await repository.saveReport(actor, input, target), status)
  }
}
