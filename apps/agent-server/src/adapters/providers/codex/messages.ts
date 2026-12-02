import type { ProviderInput } from '../../../modules/turns/ports/turn-provider.js'
import { object, type RpcObject } from './connection.js'

export function itemsIn(turn: RpcObject) {
  return Array.isArray(turn.items) ? turn.items.map(object) : []
}

export class CodexMessages {
  private readonly items = new Map<string, { text: string; final: boolean }>()

  constructor(private readonly input: Pick<ProviderInput, 'delta' | 'replace'>) {}

  async delta(itemId: unknown, text: unknown) {
    if (typeof itemId !== 'string' || typeof text !== 'string' || text.length === 0) return
    const item = this.items.get(itemId)
    if (item?.final) return
    const previous = this.text()
    this.items.set(itemId, { text: (item?.text ?? '') + text, final: false })
    await this.publish(previous)
  }

  async complete(item: RpcObject) {
    if (item.type !== 'agentMessage' || typeof item.id !== 'string' || typeof item.text !== 'string') return
    const previous = this.text()
    this.items.set(item.id, { text: item.text, final: true })
    await this.publish(previous)
  }

  private text() {
    return [...this.items.values()].map((item) => item.text).filter(Boolean).join('\n\n')
  }

  private async publish(previous: string) {
    const next = this.text()
    if (next === previous) return
    if (next.startsWith(previous)) await this.input.delta(next.slice(previous.length))
    else await this.input.replace(next)
  }
}
