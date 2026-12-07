import type { ChildProcessByStdio, SpawnOptionsWithStdioTuple, StdioNull, StdioPipe } from 'node:child_process'
import { createInterface, type Interface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'

export type RpcObject = Record<string, unknown>
export type RpcNotification = { method: string; params: RpcObject }
type AppProcess = ChildProcessByStdio<Writable, Readable, null>
export type SpawnCodex = (
  command: string,
  args: string[],
  options: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioNull>,
) => AppProcess

export function object(value: unknown): RpcObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RpcObject : {}
}

export class RpcFailure extends Error {
  constructor(readonly reason: 'rejected' | 'disconnected' | 'timeout' | 'invalid') {
    super(reason)
  }
}

export class NotificationInbox {
  private events: RpcNotification[] = []
  private failure: RpcFailure | undefined
  private wake: (() => void) | undefined

  push(event: RpcNotification) {
    if (this.failure) return
    if (this.events.length >= 1_024) {
      this.fail(new RpcFailure('invalid'))
      return
    }
    this.events.push(event)
    this.wake?.()
  }

  fail(failure: RpcFailure) {
    this.failure ??= failure
    this.wake?.()
  }

  async next(): Promise<RpcNotification> {
    while (this.events.length === 0 && !this.failure) {
      await new Promise<void>((resolve) => { this.wake = resolve })
      this.wake = undefined
    }
    const event = this.events.shift()
    if (event) return event
    throw this.failure
  }
}

type Pending = { resolve: (result: RpcObject) => void; reject: (error: RpcFailure) => void }
const maxLineBytes = 2 * 1024 * 1024

export class CodexConnection {
  readonly loadedThreads = new Set<string>()
  private readonly inboxes = new Map<string, NotificationInbox>()
  private readonly pending = new Map<number, Pending>()
  private readonly lines: Interface
  private readonly exited: Promise<void>
  private sequence = 0
  private disconnected = false
  private closing?: Promise<void>

  constructor(private readonly child: AppProcess, private readonly timeoutMs: number, private readonly gracefulClose = false) {
    this.exited = new Promise<void>((resolve) => child.once('close', () => resolve()))
    this.lines = createInterface({ input: child.stdout })
    this.lines.on('line', (line) => this.receive(line))
    this.lines.once('close', () => this.disconnect())
    child.once('error', () => this.disconnect())
    child.stdin.on('error', () => this.disconnect())
    child.stdout.on('error', () => this.disconnect())
  }

  get closed() {
    return this.disconnected
  }

  listen(threadId: string) {
    if (this.closed) throw new RpcFailure('disconnected')
    if (this.inboxes.has(threadId)) throw new RpcFailure('invalid')
    const inbox = new NotificationInbox()
    this.inboxes.set(threadId, inbox)
    return { inbox, unsubscribe: () => this.inboxes.delete(threadId) }
  }

  private receive(line: string) {
    if (Buffer.byteLength(line) > maxLineBytes) {
      this.disconnect(new RpcFailure('invalid'))
      return
    }

    let message: RpcObject
    try {
      message = object(JSON.parse(line))
    } catch {
      this.disconnect(new RpcFailure('invalid'))
      return
    }

    if (typeof message.method === 'string') {
      const params = object(message.params)
      if (typeof message.id === 'string' || typeof message.id === 'number') {
        this.notify({ id: message.id, error: { code: -32601, message: 'Unsupported server request' } })
      } else if (typeof params.threadId === 'string') {
        this.inboxes.get(params.threadId)?.push({ method: message.method, params })
      }
    } else if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id)
      if (message.error !== undefined) pending?.reject(new RpcFailure('rejected'))
      else if ('result' in message) pending?.resolve(object(message.result))
      else pending?.reject(new RpcFailure('invalid'))
    }
  }

  notify(message: RpcObject) {
    if (this.closed) return
    try {
      this.child.stdin.write(JSON.stringify(message) + '\n')
    } catch {
      this.disconnect()
    }
  }

  request(method: string, params: RpcObject) {
    if (this.closed) return Promise.reject(new RpcFailure('disconnected'))
    const id = ++this.sequence
    return new Promise<RpcObject>((resolve, reject) => {
      const timer = setTimeout(() => finish(() => reject(new RpcFailure('timeout'))), this.timeoutMs)
      const finish = (action: () => void) => {
        clearTimeout(timer)
        this.pending.delete(id)
        action()
      }
      this.pending.set(id, {
        resolve: (result) => finish(() => resolve(result)),
        reject: (error) => finish(() => reject(error)),
      })
      this.notify({ id, method, params })
    })
  }

  private disconnect(error = new RpcFailure('disconnected'), endInput = false) {
    if (this.closed) return
    this.disconnected = true
    this.lines.close()
    if (endInput) {
      this.child.stdin.end()
    } else {
      this.child.stdin.destroy()
      this.child.kill()
    }
    for (const pending of this.pending.values()) pending.reject(error)
    for (const inbox of this.inboxes.values()) inbox.fail(error)
    this.inboxes.clear()
  }

  private waitForExit(ms: number) {
    return Promise.race([this.exited.then(() => true), delay(ms, false, { ref: false })])
  }

  private async finish() {
    const endInput = this.gracefulClose && !this.closed
    this.disconnect(undefined, endInput)
    if (endInput) {
      // Let docker run --rm wait for removal before accepting the next turn for this chat.
      if (await this.waitForExit(2_000)) return
      this.child.kill()
    }
    if (!await this.waitForExit(500)) this.child.kill('SIGKILL')
  }

  close() {
    return this.closing ??= this.finish()
  }
}
