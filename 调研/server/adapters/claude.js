import { ProviderError } from './errors.js'

async function runSdkQuery(input) {
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  return query(input)
}

export function claudeAdapter({ apiKey, model, env = {}, query = runSdkQuery } = {}) {
  return {
    label: 'Claude Agent SDK',
    available: Boolean(apiKey),
    configuration: '设置 ANTHROPIC_API_KEY 后重启服务',
    async run({ prompt, cwd, sessionId, signal, onDelta }) {
      const abortController = new AbortController()
      const abort = () => abortController.abort()
      signal.throwIfAborted()
      signal.addEventListener('abort', abort, { once: true })
      let hasStreamed = false
      let finalText = ''
      let sdkSessionId = sessionId
      let stream
      try {
        stream = await query({
          prompt,
          options: {
            cwd,
            model,
            resume: sessionId,
            includePartialMessages: true,
            persistSession: true,
            verbatimPrompts: true,
            abortController,
            env: { ...env, ANTHROPIC_API_KEY: apiKey },
            tools: [],
            disallowedTools: ['*'],
            permissionMode: 'dontAsk',
            canUseTool: async () => ({ behavior: 'deny', message: '此会话仅支持文本对话。' }),
            strictMcpConfig: true,
            mcpServers: {},
            settingSources: [],
            settings: { disableAllHooks: true },
            maxTurns: 1,
          },
        })
        for await (const message of stream) {
          if (message.type === 'system' && message.subtype === 'init') sdkSessionId = message.session_id
          if (message.type === 'stream_event') {
            const { type, delta } = message.event
            if (type === 'content_block_delta' && delta?.type === 'text_delta') {
              hasStreamed = true
              onDelta(delta.text)
            }
          }
          if (message.type === 'assistant') {
            finalText = message.message.content.filter(block => block.type === 'text').map(block => block.text).join('')
          }
          if (message.type === 'result') {
            if (message.subtype !== 'success' || message.is_error) {
              throw new ProviderError('Claude 未能完成回复。请检查凭据和模型配置。')
            }
            if (!hasStreamed) onDelta(finalText || message.result || '')
            return { sessionId: message.session_id || sdkSessionId }
          }
        }
        if (signal.aborted) return { sessionId: sdkSessionId, status: 'stopped' }
        throw new ProviderError('Claude 回复意外中断。')
      } catch (error) {
        if (signal.aborted) return { sessionId: sdkSessionId, status: 'stopped' }
        throw error
      } finally {
        signal.removeEventListener('abort', abort)
        stream?.close?.()
      }
    },
  }
}
