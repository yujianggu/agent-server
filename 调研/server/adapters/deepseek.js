import { readEventData } from '../../web/sse.js'
import { ProviderError } from './errors.js'

export function deepseekAdapter({
  apiKey,
  model = 'deepseek-flash',
  fetch = globalThis.fetch,
} = {}) {
  return {
    label: 'DeepSeek',
    available: Boolean(apiKey),
    configuration: '设置 DEEPSEEK_API_KEY 后重启服务',
    async run({ messages, signal, onDelta }) {
      const response = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({ model, messages, stream: true, thinking: { type: 'disabled' } }),
        signal,
      })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw new ProviderError('DeepSeek 请求失败（HTTP ' + response.status + '）。')
      }
      for await (const data of readEventData(response.body)) {
        if (data === '[DONE]') return {}
        const chunk = JSON.parse(data)
        const choice = chunk.choices?.[0]
        if (chunk.error || choice?.finish_reason && !['stop', 'length'].includes(choice.finish_reason)) {
          throw new ProviderError('DeepSeek 未能完成回复。')
        }
        if (typeof choice?.delta?.content === 'string') onDelta(choice.delta.content)
      }
      throw new ProviderError('DeepSeek 回复意外中断。')
    },
  }
}
