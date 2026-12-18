import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { modelIdSchema, type ModelCatalog } from '@agent-server/protocol'
import { isMockProviderId } from '../../../modules/turns/mock-provider-id.js'
import { ProviderFailure, type ExecutionScope, type ProviderInput, type ProviderReconcileInput, type TurnProvider } from '../../../modules/turns/ports/turn-provider.js'
import { CodexConnection, object, RpcFailure, type NotificationInbox, type RpcObject, type SpawnCodex } from './connection.js'
import { CodexMessages, itemsIn } from './messages.js'
import { matchesWorkingDirectory, prepareNamedWorkingDirectory } from './working-directory.js'
import { ServiceError } from '../../../service-error.js'
import { prepareProjectSkills } from './project-skills.js'
import { explicitSkillInputs, invalidateSkillLoad, verifyExplicitSkills, type LoadedSkills } from './skill-loader.js'
import { bindSkillReader, skillReaderTool } from './skill-reader.js'
import { codexSkillLocation } from './skill-location.js'
import { readModelCatalog } from './models.js'

const args = [
  'app-server', '--listen', 'stdio://',
  '-c', 'features.shell_tool=false',
  '-c', 'features.multi_agent=false',
  '-c', 'features.multi_agent_v2=false',
  '-c', 'features.plugins=false',
  '-c', 'features.apps=false',
  '-c', 'features.hooks=false',
  '-c', 'features.browser_use=false',
  '-c', 'features.computer_use=false',
  '-c', 'features.image_generation=false',
  '-c', 'features.view_image=false',
  '-c', 'mcp_servers={}',
  '-c', 'web_search="disabled"',
]

export interface CodexProviderOptions {
  cwd: string
  namedWorkspaceRoot?: string
  isolatedWorkspace?: { scope: ExecutionScope; cwd: string }
  command?: string
  model?: string
  env?: NodeJS.ProcessEnv
  spawn?: SpawnCodex
  requestTimeoutMs?: number
  turnTimeoutMs?: number
  interruptTimeoutMs?: number
}

const unavailable = () => new ProviderFailure('PROVIDER_UNAVAILABLE')
const stopped = () => new ProviderFailure('TURN_STOPPED')
const unknownOutcome = () => new ProviderFailure('PROVIDER_OUTCOME_UNKNOWN', 'unknown')
const mcpName = /^[a-zA-Z0-9_-]{1,128}$/
const modelCacheMs = 30_000

function disableMcp(names: string[]) {
  if (names.some((name) => !mcpName.test(name))) throw unavailable()
  return names.flatMap((name) => ['-c', `mcp_servers.${name}.enabled=false`])
}

function checkStopped(signal: AbortSignal) {
  if (signal.aborted) throw stopped()
}

function terminal(turn: RpcObject) {
  switch (turn.status) {
    case 'completed': return
    case 'interrupted': throw stopped()
    case 'failed': throw new ProviderFailure('PROVIDER_TURN_FAILED')
    default: throw unknownOutcome()
  }
}

function textInput(text: string) {
  return { type: 'text', text, text_elements: [] }
}

interface Dispatch {
  input: ProviderInput
  connection: CodexConnection
  cwd: string
  threadId: string
  loaded?: LoadedSkills
  selected?: RpcObject[]
  providerTurnId?: string
  messages: CodexMessages
}

interface ThreadDirectory {
  canonical?: string
  cwd: string
  matches(savedCwd: string): boolean | Promise<boolean>
}

export class CodexProvider implements TurnProvider {
  private connection: CodexConnection | undefined
  private connecting: CodexConnection | undefined
  private opening: Promise<CodexConnection> | undefined
  private configuredModel: string | undefined
  private cachedModels: { connection: CodexConnection; catalog: ModelCatalog; expiresAt: number } | undefined
  private loadingModels: Promise<ModelCatalog> | undefined
  private closing = false

  constructor(private readonly options: CodexProviderOptions) {
    if (!isAbsolute(options.cwd) || (options.isolatedWorkspace && !isAbsolute(options.isolatedWorkspace.cwd))) throw new Error('Codex workspace path must be absolute')
  }

  get supportsProjectSkills() { return !this.options.isolatedWorkspace }

  async listModels(): Promise<ModelCatalog> {
    if (this.closing) throw unavailable()
    const cache = this.cachedModels
    if (cache && !cache.connection.closed && cache.expiresAt > Date.now()) return cache.catalog
    this.loadingModels ??= this.loadModels().finally(() => { this.loadingModels = undefined })
    return this.loadingModels
  }

  private async loadModels(): Promise<ModelCatalog> {
    try {
      const connection = await this.connect()
      const catalog = await readModelCatalog(connection, this.options.model ?? this.configuredModel)
      this.cachedModels = { connection, catalog, expiresAt: Date.now() + modelCacheMs }
      return catalog
    } catch {
      throw unavailable()
    }
  }

  private connect() {
    if (this.closing) throw unavailable()
    if (this.connection && !this.connection.closed) return Promise.resolve(this.connection)
    this.opening ??= this.open().finally(() => { this.opening = undefined })
    return this.opening
  }

  private async open() {
    try {
      let result = await this.preflight([])
      if (result.enabledMcp.length > 0) {
        const overrides = disableMcp(result.enabledMcp)
        await result.connection.close()
        result = await this.preflight(overrides)
      }
      if (result.enabledMcp.length > 0 || this.closing) throw unavailable()
      this.connection = result.connection
      this.configuredModel = result.configuredModel
      this.cachedModels = undefined
      return result.connection
    } catch {
      await this.connecting?.close()
      throw unavailable()
    } finally {
      this.connecting = undefined
    }
  }

  private async preflight(overrides: string[]) {
    if (this.closing) throw unavailable()
    const { cwd, command = 'codex', spawn: start = spawn, requestTimeoutMs = 15_000 } = this.options
    const { AGENT_MARKET_TOKEN_KEY: _marketKey, ...env } = this.options.env ?? process.env
    const child = start(command, [...args, ...overrides], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] })
    const connection = new CodexConnection(child, requestTimeoutMs, Boolean(this.options.isolatedWorkspace))
    this.connecting = connection
    await connection.request('initialize', {
      ...(!this.options.isolatedWorkspace && { capabilities: { experimentalApi: true } }),
      clientInfo: { name: 'agent_server', title: 'Agent Server', version: '0.1.0' },
    })
    connection.notify({ method: 'initialized' })
    const config = await this.readConfig(connection, this.options.isolatedWorkspace?.cwd ?? cwd)
    return { connection, ...config }
  }

  private async readConfig(connection: CodexConnection, cwd: string) {
    const { config } = await connection.request('config/read', { cwd, includeLayers: false })
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw unavailable()
    const rawServers = object(config).mcp_servers
    if (rawServers != null && (typeof rawServers !== 'object' || Array.isArray(rawServers))) throw unavailable()
    const servers = object(rawServers)
    const enabledMcp = Object.keys(servers).filter((name) => object(servers[name]).enabled !== false)
    const configuredModel = modelIdSchema.safeParse(object(config).model).data
    return { enabledMcp, configuredModel }
  }

  private async workingDirectory(scope: ExecutionScope): Promise<ThreadDirectory> {
    const isolated = this.options.isolatedWorkspace
    if (!isolated) {
      const directory = await prepareNamedWorkingDirectory(this.options.cwd, scope, this.options.namedWorkspaceRoot)
      return {
        canonical: directory.canonical,
        cwd: directory.cwd,
        matches: savedCwd => matchesWorkingDirectory(this.options.cwd, scope, savedCwd, directory, this.options.namedWorkspaceRoot),
      }
    }
    if (scope.userId !== isolated.scope.userId || scope.username !== isolated.scope.username ||
        scope.projectId !== isolated.scope.projectId) throw unavailable()
    return { cwd: isolated.cwd, matches: savedCwd => savedCwd === isolated.cwd }
  }

  private async checkedThread(result: RpcObject, directory: ThreadDirectory, expectedId?: string) {
    const thread = object(result.thread)
    if (typeof thread.id !== 'string' || (expectedId && thread.id !== expectedId)) throw unavailable()
    if (typeof thread.cwd !== 'string' || !await directory.matches(thread.cwd)) throw new ProviderFailure('PROVIDER_THREAD_SCOPE_MISMATCH')
    return { id: thread.id, active: object(thread.status).type === 'active' }
  }

  private async readThread(connection: CodexConnection, threadId: string, directory: ThreadDirectory) {
    const result = await connection.request('thread/read', { threadId, includeTurns: false })
    return this.checkedThread(result, directory, threadId)
  }

  private async thread(connection: CodexConnection, input: ProviderInput, directory: ThreadDirectory) {
    const { cwd } = directory
    if ((await this.readConfig(connection, cwd)).enabledMcp.length > 0) throw unavailable()
    const model = input.modelId ?? this.options.model
    const policy = { cwd, model, approvalPolicy: 'never', sandbox: 'read-only' }
    const existing = isMockProviderId(input.threadId, 'thread') ? null : input.threadId
    if (existing) {
      // Resume can override the saved cwd. Check the original before applying any overrides.
      const saved = await this.readThread(connection, existing, directory)
      if (saved.active) throw new ProviderFailure('PROVIDER_THREAD_BUSY')
      if (connection.loadedThreads.has(existing)) return existing
    }
    const result = existing
      ? await connection.request('thread/resume', { ...policy, threadId: existing, excludeTurns: true })
      : await connection.request('thread/start', { ...policy, ephemeral: false,
        ...(input.projectSkills && directory.canonical && { dynamicTools: [skillReaderTool] }) })
    const thread = await this.checkedThread(result, directory, existing ?? undefined)
    if (thread.active) throw new ProviderFailure('PROVIDER_THREAD_BUSY')
    connection.loadedThreads.add(thread.id)
    return thread.id
  }

  async run(input: ProviderInput) {
    checkStopped(input.signal)
    let skills: Awaited<ReturnType<typeof prepareProjectSkills>> | undefined
    try {
      let connection: CodexConnection
      let threadId: string
      let cwd: string
      try {
        connection = await this.connect()
        checkStopped(input.signal)
        const directory = await this.workingDirectory(input.scope)
        cwd = directory.cwd
        const location = directory.canonical ? codexSkillLocation(directory.canonical) : null
        if (location && input.projectSkills) {
          skills = await prepareProjectSkills(connection, cwd, location, input.projectSkills, input.signal,
            { userText: input.userText ?? input.text, skillNotice: input.skillNotice })
        } else {
          await input.inspectSkills?.(location)
        }
        checkStopped(input.signal)
        threadId = await this.thread(connection, input, directory)
      } catch (error) {
        checkStopped(input.signal)
        if (error instanceof ProviderFailure || error instanceof ServiceError) throw error
        throw unavailable()
      }
      await this.dispatch({ input, connection, threadId, cwd, messages: new CodexMessages(input),
        loaded: skills?.loaded }, skills?.token, skills?.systemToken)
    } finally {
      skills?.release()
    }
  }

  private async dispatch(dispatch: Dispatch, token?: string | null, systemToken?: string | null) {
    const { input, connection, threadId } = dispatch
    await input.bindThread(threadId)
    checkStopped(input.signal)
    const { inbox, unsubscribe } = connection.listen(threadId)
    try {
      if (dispatch.loaded) {
        try {
          const selected = explicitSkillInputs(input.userText ?? input.text, dispatch.loaded)
          await verifyExplicitSkills(selected, dispatch.loaded)
          dispatch.selected = selected
        } catch {
          invalidateSkillLoad(connection)
          throw new ProviderFailure('SKILL_PREPARATION_FAILED')
        }
      }
      await input.beforeDispatch(token, systemToken)
      checkStopped(input.signal)
      await this.execute(dispatch, inbox)
    } finally {
      unsubscribe()
    }
  }

  private async startTurn({ connection, input, threadId, cwd, selected }: Dispatch) {
    let result: RpcObject
    try {
      const guidance = input.instruction
        ? '仅在本轮使用以下专家指引，以本轮指引为准：\n' + input.instruction
        : input.clearExpertInstruction ? '本轮未指定专家。请按本轮用户消息处理，先前回合的专家指引不适用于本轮。' : null
      result = await connection.request('turn/start', {
        threadId,
        cwd,
        model: input.modelId ?? this.options.model,
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
        clientUserMessageId: input.clientUserMessageId,
        input: [...(guidance ? [textInput(guidance)] : []), textInput(input.text),
          ...(selected ?? [])],
      })
    } catch (error) {
      if (error instanceof RpcFailure && error.reason === 'rejected') {
        throw new ProviderFailure('PROVIDER_TURN_REJECTED')
      }
      throw error
    }
    const turn = object(result.turn)
    if (typeof turn.id !== 'string') throw new RpcFailure('invalid')
    return { ...turn, id: turn.id, status: turn.status }
  }

  private async execute(dispatch: Dispatch, inbox: NotificationInbox) {
    const { connection, input, messages, threadId } = dispatch
    const { interruptTimeoutMs = 4_000, turnTimeoutMs = 5 * 60_000 } = this.options
    let interruptTimer: ReturnType<typeof setTimeout> | undefined
    let unbind: (() => void) | undefined
    let finished = false
    let interrupted = false
    const interrupt = () => {
      if (finished || interrupted || !dispatch.providerTurnId) return
      interrupted = true
      interruptTimer = setTimeout(() => inbox.fail(new RpcFailure('timeout')), interruptTimeoutMs)
      void connection.request('turn/interrupt', { threadId, turnId: dispatch.providerTurnId })
        .catch(() => { if (!finished) inbox.fail(new RpcFailure('disconnected')) })
    }
    const deadline = setTimeout(() => inbox.fail(new RpcFailure('timeout')), turnTimeoutMs)
    input.signal.addEventListener('abort', interrupt)
    try {
      const turn = await this.startTurn(dispatch)
      dispatch.providerTurnId = turn.id
      finished = turn.status !== 'inProgress'
      if (dispatch.loaded) unbind = bindSkillReader(connection, threadId, turn.id, dispatch.loaded, input.signal)
      await input.bindTurn(turn.id)
      if (input.signal.aborted) interrupt()
      if (turn.status === 'inProgress') {
        await this.receiveTurn(inbox, turn.id, messages, () => { finished = true })
      } else {
        for (const item of itemsIn(turn)) await messages.complete(item)
        terminal(turn)
      }
    } catch (error) {
      if (!(error instanceof RpcFailure)) {
        // A persistence callback may fail before the upstream turn is finished.
        // Keep its files pinned until Codex confirms termination or the child is closed.
        if (dispatch.providerTurnId && !finished) {
          unbind?.()
          unbind = undefined
          interrupt()
          await this.drainInterrupted(connection, inbox, dispatch.providerTurnId)
        }
        throw error
      }
      finished = true
      await connection.close()
      await this.reconcile({
        scope: input.scope,
        conversationId: input.conversationId,
        threadId,
        providerTurnId: dispatch.providerTurnId ?? null,
        clientUserMessageId: input.clientUserMessageId,
        bindTurn: (id) => input.bindTurn(id),
        replace: (text) => input.replace(text),
      })
    } finally {
      finished = true
      unbind?.()
      clearTimeout(deadline)
      clearTimeout(interruptTimer)
      input.signal.removeEventListener('abort', interrupt)
    }
  }

  private async drainInterrupted(connection: CodexConnection, inbox: NotificationInbox, turnId: string) {
    try {
      for (;;) {
        const { method, params } = await inbox.next()
        const turn = object(params.turn)
        if (method === 'turn/completed' && turn.id === turnId) return
      }
    } catch {
      await connection.close()
    }
  }

  private async receiveTurn(inbox: NotificationInbox, turnId: string, messages: CodexMessages, completed: () => void) {
    for (;;) {
      const { method, params } = await inbox.next()
      const turn = object(params.turn)
      if ((params.turnId ?? turn.id) !== turnId) continue
      if (method === 'item/agentMessage/delta') await messages.delta(params.itemId, params.delta)
      if (method === 'item/completed') await messages.complete(object(params.item))
      if (method === 'turn/completed') {
        completed()
        for (const item of itemsIn(turn)) await messages.complete(item)
        terminal(turn)
        return
      }
    }
  }

  private async recoveryPage(connection: CodexConnection, threadId: string, cursor?: string) {
    const params = { threadId, limit: 1, cursor }
    try {
      return await connection.request('thread/turns/list', { ...params, itemsView: 'full' })
    } catch (error) {
      if (!(error instanceof RpcFailure) || error.reason !== 'oversized') throw error
      // Codex summary retains the client id and final answer, omitting tool
      // payloads and potentially intermediate assistant commentary.
      return connection.request('thread/turns/list', { ...params, itemsView: 'summary' })
    }
  }

  async reconcile(input: ProviderReconcileInput) {
    const { threadId, providerTurnId, clientUserMessageId } = input
    if (isMockProviderId(threadId, 'thread') || isMockProviderId(providerTurnId, 'turn')) throw unknownOutcome()
    let matched: RpcObject | undefined
    try {
      const connection = await this.connect()
      await this.readThread(connection, threadId, await this.workingDirectory(input.scope))
      // Keep the same ten-turn recovery window without combining large tool
      // histories into a single response. Codex sends newest turns first.
      const visited = new Set<string>()
      let cursor: string | undefined
      for (let page = 0; page < 10; page++) {
        const { data, nextCursor } = await this.recoveryPage(connection, threadId, cursor)
        if (!Array.isArray(data)) throw unknownOutcome()
        matched = data.map(object).find((turn) => providerTurnId
          ? turn.id === providerTurnId
          : itemsIn(turn).some((item) => item.type === 'userMessage' && item.clientId === clientUserMessageId))
        if (matched || typeof nextCursor !== 'string' || !nextCursor || visited.has(nextCursor)) break
        cursor = nextCursor
        visited.add(cursor)
      }
    } catch {
      throw unknownOutcome()
    }
    if (!matched || typeof matched.id !== 'string' || !['completed', 'interrupted', 'failed'].includes(String(matched.status))) {
      throw unknownOutcome()
    }
    if (!providerTurnId) await input.bindTurn(matched.id)
    const text = itemsIn(matched)
      .flatMap((item) => item.type === 'agentMessage' && typeof item.text === 'string' && item.text ? [item.text] : [])
      .join('\n\n')
    if (text) await input.replace(text)
    terminal(matched)
  }

  async close() {
    this.closing = true
    await (this.connecting ?? this.connection)?.close()
    await this.opening?.catch(() => undefined)
  }
}
