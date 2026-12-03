import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { modelIdSchema, type ModelCatalog } from '@agent-server/protocol'
import { isMockProviderId } from '../../../modules/turns/mock-provider-id.js'
import { ProviderFailure, type ProviderInput, type ProviderReconcileInput, type TurnProvider } from '../../../modules/turns/ports/turn-provider.js'
import { CodexConnection, object, RpcFailure, type NotificationInbox, type RpcObject, type SpawnCodex } from './connection.js'
import { CodexMessages, itemsIn } from './messages.js'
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
  threadId: string
  providerTurnId?: string
  messages: CodexMessages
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
    if (!isAbsolute(options.cwd)) throw new Error('Codex workspace path must be absolute')
  }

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
    const { cwd, env, command = 'codex', spawn: start = spawn, requestTimeoutMs = 15_000 } = this.options
    const child = start(command, [...args, ...overrides], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] })
    const connection = new CodexConnection(child, requestTimeoutMs)
    this.connecting = connection
    await connection.request('initialize', {
      clientInfo: { name: 'agent_server', title: 'Agent Server', version: '0.1.0' },
    })
    connection.notify({ method: 'initialized' })
    const { config } = await connection.request('config/read', { cwd, includeLayers: false })
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw unavailable()
    const rawServers = object(config).mcp_servers
    if (rawServers != null && (typeof rawServers !== 'object' || Array.isArray(rawServers))) throw unavailable()
    const servers = object(rawServers)
    const enabledMcp = Object.keys(servers).filter((name) => object(servers[name]).enabled !== false)
    const configuredModel = modelIdSchema.safeParse(object(config).model).data
    return { connection, enabledMcp, configuredModel }
  }

  private async thread(connection: CodexConnection, input: ProviderInput) {
    const { cwd } = this.options
    const model = input.modelId ?? this.options.model
    const policy = { cwd, model, approvalPolicy: 'never', sandbox: 'read-only' }
    const existing = isMockProviderId(input.threadId, 'thread') ? null : input.threadId
    const result = await (existing
      ? connection.loadedThreads.has(existing)
        ? connection.request('thread/read', { threadId: existing, includeTurns: false })
        : connection.request('thread/resume', { ...policy, threadId: existing, excludeTurns: true })
      : connection.request('thread/start', { ...policy, ephemeral: false }))
    const thread = object(result.thread)
    if (typeof thread.id !== 'string' || (existing && existing !== thread.id)) throw unavailable()
    if (object(thread.status).type === 'active') throw new ProviderFailure('PROVIDER_THREAD_BUSY')
    connection.loadedThreads.add(thread.id)
    return thread.id
  }

  async run(input: ProviderInput) {
    checkStopped(input.signal)
    let connection: CodexConnection
    let threadId: string
    try {
      connection = await this.connect()
      checkStopped(input.signal)
      threadId = await this.thread(connection, input)
    } catch (error) {
      checkStopped(input.signal)
      if (error instanceof ProviderFailure) throw error
      throw unavailable()
    }

    await input.bindThread(threadId)
    checkStopped(input.signal)
    const { inbox, unsubscribe } = connection.listen(threadId)
    const dispatch = { input, connection, threadId, messages: new CodexMessages(input) }
    try {
      await input.beforeDispatch()
      checkStopped(input.signal)
      await this.execute(dispatch, inbox)
    } finally {
      unsubscribe()
    }
  }

  private async startTurn({ connection, input, threadId }: Dispatch) {
    let result: RpcObject
    try {
      const guidance = input.instruction
        ? '仅在本轮使用以下专家指引，以本轮指引为准：\n' + input.instruction
        : input.clearExpertInstruction ? '本轮未指定专家。请按本轮用户消息处理，先前回合的专家指引不适用于本轮。' : null
      result = await connection.request('turn/start', {
        threadId,
        model: input.modelId ?? this.options.model,
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
        clientUserMessageId: input.clientUserMessageId,
        input: guidance ? [textInput(guidance), textInput(input.text)] : [textInput(input.text)],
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
      await input.bindTurn(turn.id)
      if (input.signal.aborted) interrupt()
      if (turn.status === 'inProgress') {
        await this.receiveTurn(inbox, turn.id, messages)
      } else {
        for (const item of itemsIn(turn)) await messages.complete(item)
        terminal(turn)
      }
    } catch (error) {
      if (!(error instanceof RpcFailure)) throw error
      finished = true
      await connection.close()
      await this.reconcile({
        threadId,
        providerTurnId: dispatch.providerTurnId ?? null,
        clientUserMessageId: input.clientUserMessageId,
        bindTurn: (id) => input.bindTurn(id),
        replace: (text) => input.replace(text),
      })
    } finally {
      finished = true
      clearTimeout(deadline)
      clearTimeout(interruptTimer)
      input.signal.removeEventListener('abort', interrupt)
    }
  }

  private async receiveTurn(inbox: NotificationInbox, turnId: string, messages: CodexMessages) {
    for (;;) {
      const { method, params } = await inbox.next()
      const turn = object(params.turn)
      if ((params.turnId ?? turn.id) !== turnId) continue
      if (method === 'item/agentMessage/delta') await messages.delta(params.itemId, params.delta)
      if (method === 'item/completed') await messages.complete(object(params.item))
      if (method === 'turn/completed') {
        for (const item of itemsIn(turn)) await messages.complete(item)
        terminal(turn)
        return
      }
    }
  }

  async reconcile(input: ProviderReconcileInput) {
    const { threadId, providerTurnId, clientUserMessageId } = input
    if (isMockProviderId(threadId, 'thread') || isMockProviderId(providerTurnId, 'turn')) throw unknownOutcome()
    let matched: RpcObject | undefined
    try {
      const connection = await this.connect()
      const { data } = await connection.request('thread/turns/list', { threadId, limit: 10, itemsView: 'full' })
      const turns = Array.isArray(data) ? data.map(object) : []
      matched = turns.find((turn) => providerTurnId
        ? turn.id === providerTurnId
        : itemsIn(turn).some((item) => item.type === 'userMessage' && item.clientId === clientUserMessageId))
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
