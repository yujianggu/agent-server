import { spawn as spawnChild } from 'node:child_process'
import { CodexConnection } from './codex-connection.js'
import { ProviderError } from './errors.js'

const args = [
  'app-server', '--listen', 'stdio://',
  '-c', 'features.shell_tool=false',
  '-c', 'features.multi_agent=false',
  '-c', 'features.multi_agent_v2=false',
  '-c', 'features.plugins=false',
  '-c', 'features.apps=false',
  '-c', 'features.hooks=false',
  '-c', 'features.view_image=false',
  '-c', 'features.browser_use=false',
  '-c', 'features.computer_use=false',
  '-c', 'features.image_generation=false',
  '-c', 'mcp_servers={}',
  '-c', 'web_search="disabled"',
]

export function codexAdapter({
  command = 'codex',
  available = true,
  model,
  env,
  spawn = spawnChild,
} = {}) {
  return {
    label: 'Codex App Server',
    available,
    configuration: '安装 Codex CLI，登录 Agent Server 的 Codex 工作目录后重启服务',
    async run({ prompt, cwd, sessionId, signal, onDelta }) {
      signal.throwIfAborted()
      const connection = new CodexConnection(spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] }))
      const notifications = connection.notifications()
      let threadId = sessionId
      let turnId
      let interruptTimer
      const abort = () => {
        if (!turnId) {
          connection.close()
          return
        }
        interruptTimer = setTimeout(() => connection.close(), 2_000)
        void connection.request('turn/interrupt', { threadId, turnId }).catch(() => connection.close())
      }
      signal.addEventListener('abort', abort, { once: true })
      try {
        await connection.request('initialize', {
          clientInfo: { name: 'agent_server', title: 'Agent Server', version: '0.1.0' },
        })
        connection.notify({ method: 'initialized' })
        const { config } = await connection.request('config/read', { cwd, includeLayers: false })
        if (Object.values(config.mcp_servers || {}).some(server => server.enabled !== false)) {
          throw new ProviderError('Codex 检测到已启用的 MCP 服务器。请使用独立的 CODEX_HOME。')
        }
        const threadOptions = { cwd, model, approvalPolicy: 'never', sandbox: 'read-only' }
        const { thread } = sessionId
          ? await connection.request('thread/resume', { ...threadOptions, threadId: sessionId, excludeTurns: true })
          : await connection.request('thread/start', threadOptions)
        threadId = thread.id
        const reply = await connection.request('turn/start', {
          threadId, input: [{ type: 'text', text: prompt, text_elements: [] }],
        })
        turnId = reply.turn.id
        const status = await streamTurn(notifications, threadId, turnId, onDelta)
        if (!status && !signal.aborted) throw new ProviderError('Codex App Server 回复意外中断。')
        return { sessionId: threadId, status: status || 'stopped' }
      } catch (error) {
        if (signal.aborted) return { sessionId: turnId ? threadId : sessionId, status: 'stopped' }
        throw error
      } finally {
        clearTimeout(interruptTimer)
        signal.removeEventListener('abort', abort)
        connection.close()
        await notifications.return()
      }
    },
  }
}

async function streamTurn(notifications, threadId, turnId, onDelta) {
  const items = new Map()
  function append(id, text) {
    if (!text) return
    if (!items.has(id) && items.size) onDelta('\n\n')
    items.set(id, (items.get(id) || '') + text)
    onDelta(text)
  }
  function finishItem(item) {
    if (item?.type !== 'agentMessage') return
    const streamed = items.get(item.id) || ''
    if (item.text.startsWith(streamed)) append(item.id, item.text.slice(streamed.length))
  }
  for await (const [{ method, params }] of notifications) {
    if (params?.threadId !== threadId || (params.turnId ?? params.turn?.id) !== turnId) continue
    if (method === 'item/agentMessage/delta') append(params.itemId, params.delta)
    if (method === 'item/completed') finishItem(params.item)
    if (method === 'turn/completed') {
      for (const item of params.turn.items || []) finishItem(item)
      if (params.turn.status === 'completed') return 'completed'
      if (params.turn.status === 'interrupted') return 'stopped'
      throw new ProviderError('Codex 未能完成回复。请检查登录状态和模型配置。')
    }
  }
}
