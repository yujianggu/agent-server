import type { SystemSkillService } from './adapters/persistence/system-skills.js'
import { recoverInstalledSkills } from './installed-skill-recovery.js'
import type { SkillInstallSync } from './modules/managed-skills/install-sync.js'
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { withAuditUser } from './audit-actor.js'
import type { AttachmentService } from './modules/attachments/ports/attachment-service.js'
import type { HomeWorkItemRepository } from './modules/home-work-items/repository.js'
import type { BusinessDashboardRepository } from './modules/business-dashboards/repository.js'
import type { BusinessSystemRepository } from './modules/business-systems/ports/business-system-repository.js'
import type { LibraryService } from './modules/library/service.js'
import type { ManagedSkills, PackageDirectory } from './modules/managed-skills/service.js'
import { publicationRuntime } from './modules/managed-skills/publication-worker.js'
import { managedPluginExpertCapabilities } from './modules/managed-plugins/expert-capabilities.js'
import { createExpertCapabilityCatalog, withInstalledExpertPlugins, type ExpertCapabilityCatalog } from './modules/experts/application/capabilities.js'
import type { ExpertRepository } from './modules/experts/ports/expert-repository.js'
import type { MarketplaceRepository } from './modules/marketplace/marketplace-repository.js'
import { createRunner, type PluginChecks, type ReportEvent } from './modules/turns/application/runner.js'
import type { TurnProvider } from './modules/turns/ports/turn-provider.js'
import { ServiceError } from './service-error.js'
import type { Actor, ConversationRepository } from './modules/conversations/ports/conversation-repository.js'
import type { ProjectRepository } from './modules/projects/ports/project-repository.js'
import { runScheduler } from './modules/tasks/application/scheduler.js'
import type { TaskRepository } from './modules/tasks/ports/task-repository.js'
import type { TurnRepository } from './modules/turns/ports/turn-repository.js'
import { createApi } from './transport/http/api.js'
import type { AdminSkillInstallations } from './transport/http/admin-skill-installations.js'
import type { AdminProjects } from './transport/http/admin-projects.js'
import type { UserAccess } from './transport/http/admin-users.js'
import type { ManagedAuth } from './transport/http/auth.js'
import type { createDictionaryApi } from './transport/http/dictionaries.js'
import type { createWorkDirectoryApi } from './transport/http/work-directories.js'
import type { FeishuOAuthHttp } from './transport/http/library-feishu-auth.js'
import { HttpError, json, publicError, success, validateRequestOrigin } from './transport/http/boundary.js'
import { serveWeb } from './transport/http/static-web.js'

type ServerOptions = {
  store: ConversationRepository & TurnRepository & PackageDirectory & {
    adminProjects: AdminProjects
    systemSkills: SystemSkillService
    systemPlugins: SystemSkillService
    adminSkillInstallations: AdminSkillInstallations
    adminPluginInstallations: AdminSkillInstallations
    projectManagement: ProjectRepository
    expertManagement: ExpertRepository
    market: MarketplaceRepository
    workItems: HomeWorkItemRepository
    businessDashboards: BusinessDashboardRepository
    businessSystems: BusinessSystemRepository
    schedules: TaskRepository
    close(): Promise<void>
  }
  provider: TurnProvider
  marketAdminUserIds?: readonly string[]
  userAccess?: UserAccess
  dictionaries?: ReturnType<typeof createDictionaryApi>
  workDirectories?: ReturnType<typeof createWorkDirectoryApi>
  businessDashboardAdminUserIds?: readonly string[]
  expertCapabilities?: ExpertCapabilityCatalog
  attachments?: AttachmentService
  library?: LibraryService
  installedPlugins?: Pick<SkillInstallSync, 'backfill' | 'recover'>
  installedSkills?: Pick<SkillInstallSync, 'backfill' | 'recover'>
  managedSkills?: ManagedSkills
  managedPlugins?: ManagedSkills & {
    pluginChanges?: PluginChecks
    backfillSystemPlugins?: (signal: AbortSignal) => Promise<void>
  }
  allowLibraryExecution?: boolean
  feishuOAuth?: FeishuOAuthHttp
  publicOrigin?: string
  webRoot?: string
  pollMs?: number
  report?: ReportEvent
} & (
  | { identity(request: IncomingMessage): Actor | null | Promise<Actor | null>; managedAuth?: never }
  | { managedAuth: ManagedAuth; identity?: never }
)

export function createAgentServer(options: ServerOptions) {
  const { store, provider, webRoot, attachments, library, allowLibraryExecution, feishuOAuth, managedAuth } = options
  const publicOrigin = managedAuth?.publicOrigin ?? options.publicOrigin
  const report = options.report ?? (() => {})
  const pollMs = options.pollMs ?? 250
  const shutdown = new AbortController()
  const skillPublications = publicationRuntime(options.managedSkills, 'skill', report)
  const pluginPublications = publicationRuntime(options.managedPlugins, 'plugin', report)
  const configuredCapabilities = options.expertCapabilities ?? createExpertCapabilityCatalog()
  const expertCapabilities = options.managedPlugins
    ? withInstalledExpertPlugins(configuredCapabilities, managedPluginExpertCapabilities(options.managedPlugins, store.market.pluginInstallations)) : configuredCapabilities
  const runner = createRunner(store, provider, pollMs, report, attachments, library, allowLibraryExecution,
    expertCapabilities, options.managedSkills?.skillChanges, options.managedPlugins?.pluginChanges)
  const api = createApi({ store, modelProvider: provider, marketAdminUserIds: options.marketAdminUserIds,
    businessDashboardAdminUserIds: options.businessDashboardAdminUserIds, canAccessAdmin: managedAuth?.canAccessAdmin,
    userAccess: options.userAccess, dictionaries: options.dictionaries, workDirectories: options.workDirectories, publicOrigin,
    expertCapabilities, attachments, library, managedSkills: skillPublications?.options, managedPlugins: pluginPublications?.options,
    allowLibraryExecution, feishuOAuth,
    shutdown: shutdown.signal, pollMs, onStop: runner.stop })
  let closing: Promise<void> | undefined
  let scheduler: Promise<void> | undefined
  let syncRecovery: Promise<void> | undefined
  let pluginRecovery: Promise<void> | undefined
  let installRecovery: Promise<void> | undefined
  let publicationRecovery: Promise<unknown> | undefined

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const requestId = randomUUID()
    response.setHeader('X-Request-Id', requestId)
    response.setHeader('X-Frame-Options', 'DENY')
    try {
      validateRequestOrigin(request, publicOrigin, Boolean(managedAuth))
      if (!request.url?.startsWith('/') || request.url.startsWith('//')) throw new HttpError('INVALID_INPUT', 400)
      const url = new URL(request.url, 'http://local.invalid')
      if (request.method === 'GET' && url.pathname === '/api/v1/health') return success(response, { status: 'ready' })
      if (request.method === 'GET' && url.pathname === '/api/v1/library/feishu/callback' && feishuOAuth) {
        return await feishuOAuth.callback(url, request, response)
      }
      if (!url.pathname.startsWith('/api/v1/')) {
        if (url.pathname === '/api' || url.pathname.startsWith('/api/')) throw new HttpError('NOT_FOUND', 404)
        return await serveWeb(webRoot, url, request, response)
      }
      if (managedAuth) {
        if (url.pathname === '/api/v1/auth' || url.pathname.startsWith('/api/v1/auth/')) {
          return await managedAuth.handle(url, request, response)
        }
        const { actor, isActive } = await managedAuth.authorize(request)
        return await withAuditUser(actor.userId, () => api(actor, url, request, response, isActive))
      }
      const actor = await options.identity?.(request)
      if (request.method === 'GET' && url.pathname === '/api/v1/auth/session') {
        return success(response, {
          mode: 'development', ssoAvailable: false, ssoProviders: [], externalIdentities: [],
          canLinkSso: false, canUnlinkSso: false, canAccessAdmin: false, context: null,
          user: actor ? { id: actor.userId, displayName: '本地用户' } : null,
        })
      }
      if (!actor) throw new HttpError('AUTH_REQUIRED', 401)
      await withAuditUser(actor.userId, () => api(actor, url, request, response))
    } catch (error) {
      if (response.destroyed) return
      if (response.headersSent) {
        response.end()
        return
      }
      if (error instanceof ServiceError) {
        json(response, error.status, { success: false,
          error: { ...publicError(error.code, requestId, error.activeTurnId), details: error.details } })
        return
      }
      report('http.unhandled_error', { requestId })
      json(response, 500, { success: false, error: publicError('INTERNAL_ERROR', requestId) })
    }
  }

  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, (request, response) => {
    void handle(request, response)
  })

  async function start(port = 8787, host = '127.0.0.1') {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    runner.start()
    publicationRecovery = Promise.all([skillPublications?.run(shutdown.signal), pluginPublications?.run(shutdown.signal)])
    syncRecovery = store.market.sourceSync.run(shutdown.signal, report)
    if (options.installedPlugins) pluginRecovery = recoverInstalledSkills(options.installedPlugins, shutdown.signal, report,
      undefined, options.managedPlugins?.backfillSystemPlugins)
    if (options.installedSkills) installRecovery = recoverInstalledSkills(options.installedSkills, shutdown.signal, report)
    scheduler = runScheduler(store.schedules, shutdown.signal, report)
    const bound = server.address() as AddressInfo
    const address = bound.family === 'IPv6' ? `[${bound.address}]` : bound.address
    return `http://${address}:${bound.port}`
  }

  async function stop() {
    shutdown.abort()
    const stopped = new Promise<void>((resolve, reject) => {
      if (!server.listening) return resolve()
      server.close(error => error ? reject(error) : resolve())
    })
    const deadline = setTimeout(() => server.closeAllConnections(), 2_000)
    try {
      await Promise.all([stopped, runner.close(), scheduler, installRecovery, pluginRecovery, syncRecovery, publicationRecovery])
    } finally {
      clearTimeout(deadline)
      await store.close()
    }
  }

  return { start, close() { return closing ??= stop() } }
}
