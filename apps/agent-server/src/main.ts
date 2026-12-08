import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CodexProvider, MockProvider } from './adapters/providers/index.js'
import { ContainerCodexProvider } from './adapters/providers/codex/container.js'
import { validateExecutionStoragePaths, validateNamedWorkspaceRoot } from './adapters/providers/codex/named-root.js'
import { createAttachmentService } from './adapters/attachments/text-files.js'
import { createOidcLogin } from './adapters/auth/oidc-client.js'
import { feishuOAuthConfig } from './adapters/library-auth/config.js'
import { createFeishuOAuth } from './adapters/library-auth/service.js'
import { createDatabaseAccounts } from './adapters/persistence/auth-accounts.js'
import { databaseTarget, openDatabase } from './adapters/persistence/database.js'
import { Store } from './adapters/persistence/index.js'
import { DisplayNameMigrationError } from './adapters/persistence/initialize.js'
import { authConfig, codexRuntimeConfig, defaultDataDirectory } from './auth-config.js'
import { createSessionAuth } from './auth-runtime.js'
import { assertLibraryProvider, libraryRuntime } from './library-runtime.js'
import { createLibraryService } from './modules/library/service.js'
import { createManagedSkills, managedPackageStorage, openManagedGit } from './modules/managed-skills/runtime.js'
import { ManagedPluginRepository } from './modules/managed-plugins/repository.js'
import { createExpertCapabilityCatalog } from './modules/experts/application/capabilities.js'
import { createAgentServer } from './server.js'
import { indexExistingWorkingDirectories } from './named-directory-startup.js'
import { createManagedAuth } from './transport/http/auth.js'
import { createFeishuOAuthHttp } from './transport/http/library-feishu-auth.js'

const localActor = {
  workspaceId: '76655413-8e84-42e2-8d82-2e32f340bd6c',
  userId: 'f79ea7ec-d39c-4575-9f5e-f5f34cd0dec1',
}

const localProjects = [
  { id: 'c7ccdb1b-b5d4-417e-ab77-fd4deb3dbcd7', name: 'agent-server', icon: 'terminal' },
  { id: '4514ad72-bce1-47fb-ada6-ce9c961c63fa', name: '研发协作', icon: 'users' },
]

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))

function settingInteger(name: string, fallback: number, max: number) {
  const value = process.env[name]
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed > max) throw new Error(`${name} is invalid`)
  return parsed
}

function runtimePath(name: string, defaultPath: string) {
  return resolve(repoRoot, process.env[name] ?? defaultPath)
}

async function main() {
  const config = authConfig(process.env)
  const feishuConfig = feishuOAuthConfig(process.env, config.publicOrigin)
  const feishuHost = process.env.AGENT_FEISHU_TENANT_HOST
  if (feishuConfig && (config.mode !== 'managed' || !feishuHost)) {
    throw new Error('Feishu requires managed authentication and AGENT_FEISHU_TENANT_HOST')
  }
  const port = settingInteger('PORT', 8787, 65535)
  const host = process.env.HOST ?? '127.0.0.1'
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
    throw new Error('Agent Server requires a loopback HOST')
  }

  let runtime: ReturnType<typeof codexRuntimeConfig>
  try {
    runtime = codexRuntimeConfig(config, process.env)
  } catch (error) {
    console.error('Check Codex runtime settings. Managed deployment requires the container image, network, model and gateway settings documented in docs/development/本地开发.md.')
    throw error
  }
  const { mode: providerMode, localUser: localCodexUser, container } = runtime
  if (!container) assertLibraryProvider(providerMode, process.env)
  const executionRoot = runtimePath('AGENT_EXECUTION_ROOT', localCodexUser ? '.agent-server/local-codex-workspace' : '.agent-server/workspace')
  const namedWorkspaceRoot = runtimePath('AGENT_NAMED_WORKSPACE_ROOT', resolve(executionRoot, 'by-name'))
  const dataDir = runtimePath('AGENT_DATA_DIR', defaultDataDirectory(config.mode, providerMode))
  const allowLocalGit = config.mode === 'development' || (config.allowLoopbackHttp && config.publicOrigin?.startsWith('http://') === true)
  const skillStorage = managedPackageStorage(dataDir, 'skills', process.env.AGENT_SKILL_GIT_REMOTE, allowLocalGit)
  const pluginStorage = managedPackageStorage(dataDir, 'plugins', process.env.AGENT_PLUGIN_GIT_REMOTE, allowLocalGit)
  const databaseOptions = { databaseUrl: process.env.DATABASE_URL, dataDir }
  const attachmentRoot = runtimePath('AGENT_ATTACHMENT_DIR', `${dataDir}.attachments`)
  const libraryRoot = process.env.AGENT_LIBRARY_ROOT ? resolve(repoRoot, process.env.AGENT_LIBRARY_ROOT) : undefined
  const fileStorage = config.mode === 'development' || process.env.AGENT_LIBRARY_BLOB_DIR
    ? runtimePath('AGENT_LIBRARY_BLOB_DIR', `${dataDir}.library`) : undefined
  const webRoot = runtimePath('AGENT_WEB_ROOT', 'apps/web/dist')
  if (providerMode === 'codex' || process.env.AGENT_NAMED_WORKSPACE_ROOT !== undefined) {
    const protectedPaths = [dataDir, attachmentRoot, webRoot, resolve(process.env.CODEX_HOME || resolve(homedir(), '.codex'))]
    const gitPaths = [...(skillStorage?.protectedPaths ?? []), ...(pluginStorage?.protectedPaths ?? [])]
    await validateExecutionStoragePaths(executionRoot, gitPaths)
    protectedPaths.push(...gitPaths)
    if (libraryRoot) protectedPaths.push(libraryRoot)
    if (fileStorage) protectedPaths.push(fileStorage)
    const target = databaseTarget(databaseOptions)
    if (target.engine === 'sqlite' && target.path !== ':memory:') protectedPaths.push(target.path)
    try {
      await validateNamedWorkspaceRoot(executionRoot, namedWorkspaceRoot, protectedPaths)
    } catch (error) {
      console.error('Check AGENT_NAMED_WORKSPACE_ROOT: use a private directory separate from service storage, or the default by-name directory.')
      throw error
    }
  }
  await mkdir(executionRoot, { recursive: true, mode: 0o700 })
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  const codexOptions = { cwd: executionRoot, namedWorkspaceRoot, command: process.env.CODEX_APP_SERVER_BIN, model: process.env.AGENT_CODEX_MODEL }
  const provider = providerMode === 'mock'
    ? new MockProvider({
      delayMs: settingInteger('AGENT_MOCK_DELAY_MS', 150, 10_000),
      modelCatalog: process.env.AGENT_CODEX_MODEL_CATALOG === '1' ? new CodexProvider(codexOptions) : undefined,
    })
    : container ? new ContainerCodexProvider(executionRoot, container, { namedWorkspaceRoot }) : new CodexProvider(codexOptions)
  const attachments = createAttachmentService({
    root: attachmentRoot,
    libraryRoot,
    libraryWorkspaceId: localActor.workspaceId,
  })
  const database = await openDatabase(databaseOptions)
  const store = new Store(database, localCodexUser)
  let app: ReturnType<typeof createAgentServer> | undefined
  const indexController = new AbortController()
  let indexing: Promise<void> = Promise.resolve()

  try {
    const accounts = createDatabaseAccounts(database)
    if (localCodexUser && !(await accounts.workspaces(localCodexUser)).length) {
      throw new Error('The local Codex user must belong to an active workspace')
    }
    const sessions = config.mode === 'managed' && config.publicOrigin ? createSessionAuth(database, process.env) : undefined
    const feishu = feishuConfig ? createFeishuOAuth(database, feishuConfig) : undefined
    const library = createLibraryService(database, libraryRuntime(process.env, fileStorage, feishu && feishuHost
      ? { tenantHost: feishuHost, getUserAccessToken: (actor) => feishu.getUserAccessToken(actor) } : undefined))
    const identity = sessions && config.publicOrigin
      ? { managedAuth: createManagedAuth({
          publicOrigin: config.publicOrigin,
          allowLoopbackHttp: config.allowLoopbackHttp,
          sessions,
          accounts,
          oidc: config.oidc ? createOidcLogin(database, config.oidc) : undefined,
          trustProxyIp: config.trustProxyIp,
        }) }
      : { identity: () => localActor }
    const managedSkills = await createManagedSkills(database, skillStorage)
    const pluginGit = await openManagedGit(pluginStorage)
    const managedPlugins = pluginGit && { git: pluginGit, repository: new ManagedPluginRepository(database),
      ensureDraftSpace: managedSkills?.ensureDraftSpace }
    app = createAgentServer({
      ...identity, store, provider, attachments, library, allowLibraryExecution: providerMode === 'mock', publicOrigin: config.publicOrigin,
      managedSkills, managedPlugins,
      executionUserId: localCodexUser,
      marketAdminUserIds: process.env.AGENT_MARKET_ADMIN_USER_IDS?.split(',').map(id => id.trim()).filter(Boolean),
      businessDashboardAdminUserIds: process.env.AGENT_BUSINESS_DASHBOARD_ADMIN_USER_IDS?.split(',').map(id => id.trim()).filter(Boolean)
        ?? (config.mode === 'development' ? [localActor.userId] : []),
      expertCapabilities: createExpertCapabilityCatalog(process.env.AGENT_EXPERT_CAPABILITIES_FILE
        ? runtimePath('AGENT_EXPERT_CAPABILITIES_FILE', '') : undefined),
      feishuOAuth: feishu && sessions ? createFeishuOAuthHttp(feishu, sessions, config.trustProxyIp) : undefined,
      webRoot,
      report(event, fields) { console.error(JSON.stringify({ event, ...fields })) },
    })
    if (config.mode === 'development') await store.ensureLocalActor(localActor, localProjects)
    const origin = await app.start(port, host)
    console.log(`Agent Server listening at ${origin} (${providerMode}, ${config.mode})`)
    if (providerMode === 'codex') {
      const userId = config.mode === 'development' ? localActor.userId : localCodexUser
      indexing = indexExistingWorkingDirectories(database, executionRoot, userId, indexController.signal,
        scope => console.error(JSON.stringify({ event: 'codex.directory_name_unavailable', ...scope })), namedWorkspaceRoot
      ).catch(() => console.error('Could not finish indexing existing Codex working directories'))
    }
  } catch (error) {
    await (app?.close() ?? store.close())
    throw error
  }

  function halt() {
    indexController.abort()
    void indexing.then(() => app?.close()).catch(() => {
      console.error('Agent Server shutdown failed')
      process.exitCode = 1
    })
  }
  process.once('SIGINT', halt)
  process.once('SIGTERM', halt)
}

void main().catch(error => {
  if (error instanceof DisplayNameMigrationError) console.error(error.message)
  else console.error(error instanceof Error ? `Agent Server could not start (${error.name})` : 'Agent Server could not start')
  process.exitCode = 1
})
