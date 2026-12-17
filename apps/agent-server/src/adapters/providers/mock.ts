import { setTimeout as delay } from 'node:timers/promises'
import type { ModelCatalog } from '@agent-server/protocol'
import { ProviderFailure, type ProviderInput, type TurnProvider } from '../../modules/turns/ports/turn-provider.js'

export class MockProvider implements TurnProvider {
  readonly simulatedExecution = true
  private readonly lifetime = new AbortController()

  constructor(private readonly options: {
    delayMs?: number
    modelCatalog?: Required<Pick<TurnProvider, 'listModels' | 'close'>>
  } = {}) {}

  async listModels(): Promise<ModelCatalog> {
    if (this.options.modelCatalog) return this.options.modelCatalog.listModels()
    return {
      models: [
        { id: 'mock-standard', name: '模拟标准模型' },
        { id: 'mock-fast', name: '模拟快速模型' },
      ],
      defaultModelId: 'mock-standard',
    }
  }

  async run(input: ProviderInput) {
    const { delayMs = 100 } = this.options
    const signal = AbortSignal.any([input.signal, this.lifetime.signal])
    let dispatched = false
    const sample = [...input.text].slice(0, 160).join('')
    const response = [
      '我收到你的任务。\n\n',
      input.instruction ? '本轮已应用所选专家的指引。\n\n' : '',
      '任务：' + sample + '\n\n',
      '这是本地模拟回复，可用于验证流式会话和停止操作。',
    ].filter(Boolean)
    try {
      signal.throwIfAborted()
      await input.inspectSkills?.(null)
      await input.bindThread(input.threadId ?? 'mock-thread-' + input.clientUserMessageId)
      await input.beforeDispatch()
      dispatched = true
      signal.throwIfAborted()
      await input.bindTurn('mock-turn-' + input.clientUserMessageId)
      for (const part of response) {
        await delay(delayMs, undefined, { signal })
        await input.delta(part)
      }
    } catch (error) {
      if (input.signal.aborted) throw new ProviderFailure('TURN_STOPPED')
      if (this.lifetime.signal.aborted) {
        throw dispatched
          ? new ProviderFailure('PROVIDER_OUTCOME_UNKNOWN', 'unknown')
          : new ProviderFailure('PROVIDER_UNAVAILABLE')
      }
      throw error
    }
  }

  async close() {
    this.lifetime.abort()
    await this.options.modelCatalog?.close()
  }
}
