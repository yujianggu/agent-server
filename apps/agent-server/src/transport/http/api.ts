import { systemSkillsApi } from './system-skills.js'
import type { SystemSkillService } from '../../adapters/persistence/system-skills.js'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  completeHomeWorkItemSchema, conversationIdSchema, createHomeWorkItemSchema, continueSchema, homeWorkItemReferenceSchema, idSchema, libraryReferenceSchema, newConversationSchema, renameConversationSchema,
  projectIdSchema, turnFeedbackUpdateSchema, uploadAttachmentSchema, viewStateSchema,
  type FileRef,
} from '@agent-server/protocol'
import { z } from 'zod'
import type { AttachmentService } from '../../modules/attachments/ports/attachment-service.js'
import type { HomeWorkItemRepository } from '../../modules/home-work-items/repository.js'
import type { BusinessDashboardRepository } from '../../modules/business-dashboards/repository.js'
import type { BusinessSystemRepository } from '../../modules/business-systems/ports/business-system-repository.js'
import type { LibraryService } from '../../modules/library/service.js'
import type { ManagedSkills, PackageDirectory } from '../../modules/managed-skills/service.js'
import type { ExpertCapabilityCatalog } from '../../modules/experts/application/capabilities.js'
import type { ExpertRepository } from '../../modules/experts/ports/expert-repository.js'
import type { MarketplaceRepository } from '../../modules/marketplace/marketplace-repository.js'
import type { Actor, ConversationRepository } from '../../modules/conversations/ports/conversation-repository.js'
import type { ProjectRepository } from '../../modules/projects/ports/project-repository.js'
import type { TaskRepository } from '../../modules/tasks/ports/task-repository.js'
import type { TurnRepository } from '../../modules/turns/ports/turn-repository.js'
import { availableModels, validateSelectedModel } from '../../modules/turns/application/model-selection.js'
import type { TurnProvider } from '../../modules/turns/ports/turn-provider.js'
import { boundedInteger, HttpError, idempotencyKey, parse, readJson, success } from './boundary.js'
import { createAdminProjectApi, type AdminProjects } from './admin-projects.js'
import { listAdminSkillInstallations, type AdminSkillInstallations } from './admin-skill-installations.js'
import { changeUserAccess, type UserAccess } from './admin-users.js'
import { createEventStream } from './events.js'
import { createBusinessDashboardApi } from './business-dashboards.js'
import { createProjectApi } from './projects.js'
import { createExpertApi } from './experts.js'
import { createTaskApi } from './tasks.js'
import { createLibraryApi } from './library.js'
import { createMarketApi, createMarketSourcesAdminApi, createSkillMarketAdminApi } from './market.js'
import { createManagedSkillApi } from './managed-skills.js'
import type { createDictionaryApi } from './dictionaries.js'
import type { createWorkDirectoryApi } from './work-directories.js'
import type { FeishuOAuthHttp } from './library-feishu-auth.js'

type RouteContext = {
  store: ConversationRepository & TurnRepository & PackageDirectory & {
    adminProjects: AdminProjects
    systemSkills: SystemSkillService
    systemPlugins: SystemSkillService
    adminSkillInstallations: AdminSkillInstallations
    adminPluginInstallations: AdminSkillInstallations
    projectManagement: ProjectRepository
    schedules: TaskRepository
    expertManagement: ExpertRepository
    market: MarketplaceRepository
    workItems: HomeWorkItemRepository
    businessDashboards: BusinessDashboardRepository
    businessSystems: BusinessSystemRepository
  }
  modelProvider: Pick<TurnProvider, 'listModels' | 'simulatedExecution'>
  marketAdminUserIds?: readonly string[]
  canAccessAdmin?: (userId: string) => Promise<boolean>
  userAccess?: UserAccess
  dictionaries?: ReturnType<typeof createDictionaryApi>
  workDirectories?: ReturnType<typeof createWorkDirectoryApi>
  businessDashboardAdminUserIds?: readonly string[]
  publicOrigin?: string
  expertCapabilities: ExpertCapabilityCatalog
  attachments?: AttachmentService
  library?: LibraryService
  managedSkills?: ManagedSkills
  managedPlugins?: ManagedSkills
  allowLibraryExecution?: boolean
  feishuOAuth?: FeishuOAuthHttp
  shutdown: AbortSignal
  pollMs: number
  onStop(turnId: string): void
}

const viewSchema = z.enum(['recent', 'personal', 'pinned', 'project', 'library-space'])
const querySchema = z.string().trim().min(1).max(120)
const listCursorSchema = z.string().min(1).max(512)
const providerSchema = z.literal('codex')
const emptyObject = z.strictObject({})

export function createApi({ store, modelProvider, marketAdminUserIds, expertCapabilities, attachments, library, managedSkills, managedPlugins,
  businessDashboardAdminUserIds, canAccessAdmin, userAccess, dictionaries, workDirectories, publicOrigin, allowLibraryExecution = false, feishuOAuth, shutdown, pollMs, onStop }: RouteContext) {
  const stream = createEventStream(store, shutdown, pollMs)
  const adminProjects = createAdminProjectApi(store.adminProjects)
  const projects = createProjectApi(store.projectManagement, store, attachments, library, allowLibraryExecution)
  const tasks = createTaskApi(store.schedules)
  const experts = createExpertApi(store.expertManagement, expertCapabilities, store)
  const libraryApi = library ? createLibraryApi(library) : undefined
  const market = createMarketApi(store.market, marketAdminUserIds)
  const marketSourcesAdmin = createMarketSourcesAdminApi(store.market)
  const skillMarketAdmin = createSkillMarketAdminApi(store.market)
  const pluginMarketAdmin = createSkillMarketAdminApi(store.market, 'plugin')
  const dashboards = createBusinessDashboardApi(store.businessDashboards, businessDashboardAdminUserIds, publicOrigin)
  const skills = createManagedSkillApi(managedSkills, 'skills', store)
  const plugins = createManagedSkillApi(managedPlugins, 'plugins', store)

  async function verifyLocalFiles(actor: Actor, refs: FileRef[] = []) {
    const local = refs.filter(({ kind }) => kind !== 'library-version')
    if (!local.length) return
    if (!attachments) throw new HttpError('ATTACHMENT_NOT_READY', 422)
    await attachments.resolve(actor, local)
  }

  async function verifyLibraryFiles(actor: Actor, refs: FileRef[], spaceId?: string | null) {
    const versions = [...new Map(refs.filter(({ kind }) => kind === 'library-version').map((ref) => [ref.id, ref])).values()]
    if (!versions.length) return
    if (!library) throw new HttpError('CAPABILITY_UNAVAILABLE', 422)
    await library.prepareRefs(actor, versions, spaceId)
  }

  async function prepareLibrarySubmission(actor: Actor, spaceId: string | null | undefined, refs: FileRef[], history: FileRef[] = []) {
    if (spaceId && refs.some(({ kind }) => kind !== 'library-version')) throw new HttpError('INVALID_INPUT', 400)
    const protectedContent = spaceId || history.length || refs.some(({ kind }) => kind === 'library-version')
    if (protectedContent && (!allowLibraryExecution || !library)) throw new HttpError('LIBRARY_EXECUTION_DISABLED', 422)
    await verifyLibraryFiles(actor, [...history, ...refs], spaceId)
  }

  return async function api(actor: Actor, url: URL, request: IncomingMessage, response: ServerResponse, isSessionActive?: () => Promise<boolean>) {
    const path = url.pathname.slice('/api/v1'.length)
    const route = `${request.method} ${path}`
    const params = url.searchParams
    const requireActiveSession = async () => {
      if (isSessionActive && !await isSessionActive()) throw new HttpError('AUTH_REQUIRED', 401)
    }
    if (path === '/admin' || path.startsWith('/admin/')) {
      const requireAdmin = async () => {
        await requireActiveSession()
        if (!await canAccessAdmin?.(actor.userId)) throw new HttpError('FORBIDDEN', 403)
      }
      await requireAdmin()
      if (path.startsWith('/admin/users/')) {
        if (!userAccess) throw new HttpError('CAPABILITY_UNAVAILABLE', 503)
        return changeUserAccess(userAccess, actor.userId, path, params, request, response, requireAdmin)
      }
      if (path === '/admin/projects' || path.startsWith('/admin/projects/')) {
        return adminProjects(actor, path, params, request, response, requireAdmin)
      }
      if (path === '/admin/market' || path.startsWith('/admin/market/')) {
        return marketSourcesAdmin(actor, path, params, request, response, requireAdmin)
      }
      const collection = /^\/admin\/(skills|plugins)(?:\/|$)/.exec(path)?.[1]
      if (collection) {
        const plugin = collection === 'plugins'
        const root = '/admin/' + collection
        if (path === root + '/system' || path === root + '/system/files') {
          const service = plugin ? store.systemPlugins : store.systemSkills
          return systemSkillsApi(service, actor, path, params, request, response, requireAdmin)
        }
        if (request.method === 'GET' && path === root + '/installations') {
          const queries = plugin ? store.adminPluginInstallations : store.adminSkillInstallations
          return listAdminSkillInstallations(queries, params, response, requireAdmin)
        }
        const marketAdmin = plugin ? pluginMarketAdmin : skillMarketAdmin
        return marketAdmin(actor, path, params, request, response, requireAdmin)
      }
      if (path === '/admin/work-directories' || path.startsWith('/admin/work-directories/')) {
        if (!workDirectories) throw new HttpError('CAPABILITY_UNAVAILABLE', 503)
        return workDirectories(path, params, request, response, requireAdmin)
      }
      if (path === '/admin/dictionaries' || path.startsWith('/admin/dictionaries/')) {
        if (!dictionaries) throw new HttpError('CAPABILITY_UNAVAILABLE', 503)
        return dictionaries(actor, path, params, request, response, requireAdmin)
      }
      throw new HttpError('NOT_FOUND', 404)
    }
    if (path.startsWith('/dictionaries/') && request.method === 'GET') {
      if (!dictionaries) throw new HttpError('CAPABILITY_UNAVAILABLE', 503)
      await store.authorize(actor)
      await requireActiveSession()
      return dictionaries(actor, path, params, request, response, requireActiveSession)
    }
    if (path === '/projects' || path.startsWith('/projects/')) return projects(actor, path, request, response)
    if (path === '/tasks' || path.startsWith('/tasks/')) return tasks(actor, path, request, response)
    if (path === '/experts' || path.startsWith('/experts/')) return experts(actor, path, request, response)
    if (path === '/skills' || path.startsWith('/skills/')) return skills(actor, path, params, request, response, requireActiveSession)
    if (path === '/plugins' || path.startsWith('/plugins/')) return plugins(actor, path, params, request, response, requireActiveSession)
    if (path === '/market' || path.startsWith('/market/')) return market(actor, path, params, request, response, requireActiveSession)
    if (path === '/business-dashboards' || path.startsWith('/business-dashboards/')) {
      return dashboards(actor, path, request, response, requireActiveSession)
    }
    if (route === 'GET /business-systems') return success(response, await store.businessSystems.list(actor))
    if (route === 'GET /library/feishu/status') {
      return feishuOAuth ? feishuOAuth.status(actor, response) : success(response, { connected: false })
    }
    if (route === 'POST /library/feishu/authorize' && feishuOAuth) return feishuOAuth.authorize(actor, request, response)
    const legacyFiles = route === 'GET /library/files' && attachments?.canBrowseLibrary(actor)
      && !['view', 'sourceId', 'spaceId', 'type'].some((key) => params.has(key))
    if (libraryApi && path.startsWith('/library/') && !legacyFiles) return libraryApi(actor, path, request, response)
    if (route === 'GET /home/work-items') return success(response, await store.workItems.list(actor))
    if (route === 'POST /home/work-items') {
      const input = parse(createHomeWorkItemSchema, await readJson(request))
      const key = request.headers['idempotency-key'] === undefined ? undefined : idempotencyKey(request)
      await requireActiveSession()
      return success(response, await store.workItems.create(actor, input, key), 201)
    }
    const completeItem = /^\/home\/work-items\/([^/]+)\/complete$/.exec(path)
    if (request.method === 'POST' && completeItem) {
      const id = parse(homeWorkItemReferenceSchema, completeItem[1])
      const { note } = parse(completeHomeWorkItemSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await store.workItems.complete(actor, id, note))
    }
    if (route === 'GET /home') {
      await store.authorize(actor)
      const [personalProject, projects, pinned, personal, recent] = await Promise.all([
        store.personalProject(actor),
        store.projects(actor),
        store.list(actor, { view: 'pinned', limit: 20 }),
        store.list(actor, { view: 'personal', limit: 5 }),
        store.list(actor, { view: 'recent', limit: 20 }),
      ])
      return success(response, { personalProject, projects, pinned: pinned.items, personal, recent: recent.items })
    }
    if (route === 'GET /home/options') {
      parse(providerSchema, params.get('providerId') ?? 'codex')
      const projectId = parse(projectIdSchema.nullable(), params.get('projectId'))
      const librarySpaceId = parse(libraryReferenceSchema.nullable(), params.get('librarySpaceId'))
      await store.authorize(actor, projectId, librarySpaceId)
      const [personalProject, projectOptions, expertOptions, models] = await Promise.all([
        store.personalProject(actor), store.projects(actor), store.expertManagement.list(actor),
        availableModels(modelProvider),
      ])
      await requireActiveSession()
      return success(response, {
        ...models,
        simulatedExecution: modelProvider.simulatedExecution,
        providerId: 'codex', available: !librarySpaceId || Boolean(library && allowLibraryExecution),
        personalProject, projects: projectOptions,
        experts: expertOptions.filter(expert => expert.enabled).map(({ id, name }) => ({ id, name })), plugins: [],
        capabilities: {
          files: !librarySpaceId && Boolean(attachments),
          library: librarySpaceId ? Boolean(library && allowLibraryExecution) : attachments?.canBrowseLibrary(actor) ?? false,
          ...(library ? { libraryVersions: allowLibraryExecution } : {}),
          plugins: false,
        },
      })
    }
    if (route === 'GET /conversations' || route === 'GET /conversations/search') {
      const search = route.endsWith('/search')
      const view = parse(viewSchema, search ? 'recent' : params.get('view') ?? 'recent')
      const projectId = view === 'project' ? parse(projectIdSchema, params.get('projectId')) : undefined
      const librarySpaceId = view === 'library-space' ? parse(libraryReferenceSchema, params.get('librarySpaceId')) : undefined
      const q = search ? parse(querySchema, params.get('q')) : undefined
      const cursor = parse(listCursorSchema.optional(), params.get('cursor') ?? undefined)
      const limit = boundedInteger(params.get('limit'), 20, 1, 100)
      await store.authorize(actor, projectId, librarySpaceId)
      return success(response, await store.list(actor, { view, projectId, librarySpaceId, q, cursor, limit }))
    }
    if (route === 'POST /conversations') {
      const key = idempotencyKey(request)
      const body = parse(newConversationSchema, await readJson(request))
      const hasLibrary = body.librarySpaceId || body.fileRefs?.some(({ kind }) => kind === 'library-version')
      if (body.modelId || hasLibrary) await store.authorize(actor, body.projectId, body.librarySpaceId)
      if (hasLibrary) await prepareLibrarySubmission(actor, body.librarySpaceId, body.fileRefs ?? [])
      const models = body.modelId ? await availableModels(modelProvider) : undefined
      if (body.modelId) await requireActiveSession()
      const result = await store.submit(actor, key, body, undefined, async () => {
        validateSelectedModel(body.modelId, models)
        if (body.pluginIds?.length) throw new HttpError('PLUGIN_UNAVAILABLE', 422)
        await verifyLocalFiles(actor, body.fileRefs)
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
    const conversationId = parse(conversationIdSchema, conversation[1])
    const action = `${request.method} ${conversation[2] ?? ''}`
    if (action === 'POST /turns') {
      const key = idempotencyKey(request)
      const input = parse(continueSchema, await readJson(request))
      const context = await store.libraryContext(actor, conversationId)
      await prepareLibrarySubmission(actor, context.spaceId, 'text' in input ? input.fileRefs ?? [] : [], context.refs)
      const modelId = 'text' in input ? input.modelId : undefined
      const models = modelId ? await availableModels(modelProvider) : undefined
      if (modelId) await requireActiveSession()
      const result = await store.submit(actor, key, input, conversationId, async () => {
        if (!('text' in input)) return
        validateSelectedModel(modelId, models)
        await verifyLocalFiles(actor, input.fileRefs)
      })
      return success(response, result, 202)
    }
    const authorizeHistory = async () => {
      const context = await store.libraryContext(actor, conversationId)
      await verifyLibraryFiles(actor, context.refs, context.spaceId)
      await requireActiveSession()
      // Source authorization can take network time. Recheck local access to the captured data before releasing it.
      await store.authorizeConversation(actor, conversationId, context.refs)
    }
    if (action === 'GET ') {
      const limit = boundedInteger(params.get('limit'), 50, 1, 100)
      const detail = await store.detail(actor, conversationId, limit)
      await authorizeHistory()
      return success(response, detail)
    }
    if (action === 'PATCH ') {
      const { title } = parse(renameConversationSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await store.renameConversation(actor, conversationId, title))
    }
    if (action === 'DELETE ') {
      await requireActiveSession()
      return success(response, await store.deleteConversation(actor, conversationId))
    }
    if (action === 'GET /messages') {
      const before = parse(listCursorSchema.optional(), params.get('before') ?? undefined)
      const limit = boundedInteger(params.get('limit'), 50, 1, 100)
      const messages = await store.messages(actor, conversationId, before, limit)
      await authorizeHistory()
      return success(response, messages)
    }
    if (action === 'PATCH /view-state') {
      const input = parse(viewStateSchema, await readJson(request))
      return success(response, await store.viewState(actor, conversationId, input))
    }
    if (action === 'GET /events') return stream(actor, conversationId, url, request, response, isSessionActive, authorizeHistory)
    const feedbackRoute = /^PATCH \/turns\/([^/]+)\/feedback$/.exec(action)
    if (feedbackRoute) {
      const turnId = parse(idSchema, feedbackRoute[1])
      const { feedback } = parse(turnFeedbackUpdateSchema, await readJson(request))
      await authorizeHistory()
      return success(response, await store.setTurnFeedback(actor, conversationId, turnId, feedback))
    }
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
