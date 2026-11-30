import { EventEmitter, on } from 'node:events'
import { createInterface } from 'node:readline'
import { ProviderError } from './errors.js'

export class CodexConnection {
  #events = new EventEmitter()
  #pending = new Map()
  #id = 0
  #closed = false

  constructor(child) {
    this.child = child
    this.lines = createInterface({ input: child.stdout })
    this.lines.on('line', line => this.#receive(line))
    this.lines.once('close', () => this.close())
    child.once('error', () => this.close())
    child.once('close', () => this.close())
    child.stdin.on('error', () => this.close())
  }

  notifications() {
    return on(this.#events, 'notification', { close: ['close'] })
  }

  #receive(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      this.close()
      return
    }
    const { id, method, params, error, result } = message
    if (method && id !== undefined) {
      this.notify({ id, error: { code: -32601, message: 'Client request is unsupported' } })
    } else if (method) {
      this.#events.emit('notification', { method, params })
    } else if (this.#pending.has(id)) {
      this.#pending.get(id)({ error, result })
    }
  }

  notify(message) {
    if (!this.#closed) this.child.stdin.write(JSON.stringify(message) + '\n')
  }

  request(method, params) {
    if (this.#closed) return Promise.reject(new ProviderError('Codex App Server 连接已关闭。'))
    const id = ++this.#id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new ProviderError('Codex App Server 请求超时。'))
      }, 30_000)
      this.#pending.set(id, response => {
        clearTimeout(timer)
        this.#pending.delete(id)
        if (!response || response.error) {
          reject(new ProviderError('Codex App Server 请求失败（' + method + '）。'))
        } else {
          resolve(response.result)
        }
      })
      this.notify({ id, method, ...(params ? { params } : {}) })
    })
  }

  close() {
    if (this.#closed) return
    this.#closed = true
    this.lines.close()
    this.#events.emit('close')
    for (const finish of this.#pending.values()) finish()
    this.child.kill()
  }
}
