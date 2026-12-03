import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CodexProvider, MockProvider } from './adapters/providers/index.js'
import { createAttachmentService } from './adapters/attachments/text-files.js'
import { createOidcLogin } from './adapters/auth/oidc-client.js'
import { feishuOAuthConfig } from './adapters/library-auth/config.js'
import { createFeishuOAuth } from './adapters/library-auth/service.js'
import { createDatabaseAccounts } from './adapters/persistence/auth-accounts.js'
import { openDatabase } from './adapters/persistence/database.js'
import { Store } from './adapters/persistence/index.js'
import { authConfig, defaultDataDirectory, managedCodexUser } from './auth-config.js'
import { createSessionAuth } from './auth-runtime.js'
import { assertLibraryProvider, libraryRuntime } from './library-runtime.js'
import { createLibraryService } from './modules/library/service.js'
import { createExpertCapabilityCatalog } from './modules/experts/application/capabilities.js'
import { createAgentServer } from './server.js'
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

  const providerMode = process.env.AGENT_PROVIDER ?? (config.mode === 'managed' ? 'mock' : 'codex')
  if (providerMode !== 'codex' && providerMode !== 'mock') throw new Error('AGENT_PROVIDER must be codex or mock')
  assertLibraryProvider(providerMode, process.env)
  const localCodexUser = managedCodexUser(config, providerMode, process.env)
  const executionRoot = runtimePath('AGENT_EXECUTION_ROOT', localCodexUser ? '.agent-server/local-codex-workspace' : '.agent-server/workspace')
  const dataDir = runtimePath('AGENT_DATA_DIR', defaultDataDirectory(config.mode, providerMode))
  await mkdir(executionRoot, { recursive: true, mode: 0o700 })
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  const codexOptions = { cwd: executionRoot, command: process.env.CODEX_APP_SERVER_BIN, model: process.env.AGENT_CODEX_MODEL }
  const provider = providerMode === 'mock'
    ? new MockProvider({
      delayMs: settingInteger('AGENT_MOCK_DELAY_MS', 150, 10_000),
      modelCatalog: process.env.AGENT_CODEX_MODEL_CATALOG === '1' ? new CodexProvider(codexOptions) : undefined,
    })
    : new CodexProvider(codexOptions)
  const attachments = createAttachmentService({
    root: runtimePath('AGENT_ATTACHMENT_DIR', `${dataDir}.attachments`),
    libraryRoot: process.env.AGENT_LIBRARY_ROOT ? resolve(repoRoot, process.env.AGENT_LIBRARY_ROOT) : undefined,
    libraryWorkspaceId: localActor.workspaceId,
  })
  const database = await openDatabase({ databaseUrl: process.env.DATABASE_URL, dataDir })
  const store = new Store(database, localCodexUser)
  let app: ReturnType<typeof createAgentServer> | undefined

  try {
    const accounts = createDatabaseAccounts(database)
    if (localCodexUser && !(await accounts.workspaces(localCodexUser)).length) {
      throw new Error('The local Codex user must belong to an active workspace')
    }
    const sessions = config.mode === 'managed' && config.publicOrigin ? createSessionAuth(database, process.env) : undefined
    const feishu = feishuConfig ? createFeishuOAuth(database, feishuConfig) : undefined
    const fileStorage = config.mode === 'development' || process.env.AGENT_LIBRARY_BLOB_DIR
      ? runtimePath('AGENT_LIBRARY_BLOB_DIR', `${dataDir}.library`) : undefined
    const library = createLibraryService(database, libraryRuntime(process.env, fileStorage, feishu && feishuHost
      ? { tenantHost: feishuHost, getUserAccessToken: (actor) => feishu.getUserAccessToken(actor) } : undefined))
    const identity = sessions && config.publicOrigin
      ? { managedAuth: createManagedAuth({
          publicOrigin: config.publicOrigin,
          allowLoopbackHttp: config.allowLoopbackHttp,
          sessions,
          accounts,
          allowedUserId: localCodexUser,
          oidc: config.oidc ? createOidcLogin(database, config.oidc) : undefined,
          trustProxyIp: config.trustProxyIp,
        }) }
      : { identity: () => localActor }
    app = createAgentServer({
      ...identity, store, provider, attachments, library, allowLibraryExecution: providerMode === 'mock', publicOrigin: config.publicOrigin,
      expertCapabilities: createExpertCapabilityCatalog(process.env.AGENT_EXPERT_CAPABILITIES_FILE
        ? runtimePath('AGENT_EXPERT_CAPABILITIES_FILE', '') : undefined),
      feishuOAuth: feishu && sessions ? createFeishuOAuthHttp(feishu, sessions, config.trustProxyIp) : undefined,
      webRoot: runtimePath('AGENT_WEB_ROOT', 'apps/web/dist'),
      report(event, fields) { console.error(JSON.stringify({ event, ...fields })) },
    })
    if (config.mode === 'development') await store.ensureLocalActor(localActor, localProjects)
    const origin = await app.start(port, host)
    console.log(`Agent Server listening at ${origin} (${providerMode}, ${config.mode})`)
  } catch (error) {
    await (app?.close() ?? store.close())
    throw error
  }

  function halt() {
    void app?.close().catch(() => {
      console.error('Agent Server shutdown failed')
      process.exitCode = 1
    })
  }
  process.once('SIGINT', halt)
  process.once('SIGTERM', halt)
}

void main().catch(error => {
  console.error(error instanceof Error ? `Agent Server could not start (${error.name})` : 'Agent Server could not start')
  process.exitCode = 1
})
