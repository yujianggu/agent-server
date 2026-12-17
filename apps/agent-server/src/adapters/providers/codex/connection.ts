import type { ChildProcessByStdio, SpawnOptionsWithStdioTuple, StdioNull, StdioPipe } from 'node:child_process'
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
  constructor(readonly reason: 'rejected' | 'disconnected' | 'timeout' | 'invalid' | 'oversized') {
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

type Pending = { maxBytes: number; resolve: (result: RpcObject) => void; reject: (error: RpcFailure) => void }
type ToolHandler = (params: RpcObject) => Promise<RpcObject>
const maxLineBytes = 2 * 1024 * 1024
const maxListBytes = 8 * 1024 * 1024

// Codex puts the numeric response id before result/error. Never infer an id
// from a nested item, notification or server request.
function responseId(buffer: Buffer, used: number, next: Buffer) {
  const prefix = buffer.toString('latin1', 0, Math.min(used, 256)) + next.toString('latin1', 0, 256)
  const match = /^\s*\{\s*(?:"jsonrpc"\s*:\s*"2\.0"\s*,\s*)?"id"\s*:\s*(\d+)\s*,\s*"(?:result|error)"\s*:/.exec(prefix)
  return match ? Number(match[1]) : undefined
}

export class CodexConnection {
  readonly loadedThreads = new Set<string>()
  private readonly inboxes = new Map<string, NotificationInbox>()
  private readonly tools = new Map<string, ToolHandler>()
  private revision = 0
  private readonly pending = new Map<number, Pending>()
  private line = Buffer.alloc(0)
  private used = 0
  private dropping = false
  private lineLimit = maxLineBytes
  private readonly exited: Promise<void>
  private sequence = 0
  private disconnected = false
  private closing?: Promise<void>

  constructor(private readonly child: AppProcess, private readonly timeoutMs: number, private readonly gracefulClose = false) {
    this.exited = new Promise<void>((resolve) => child.once('close', () => resolve()))
    child.stdout.on('data', (chunk: Buffer) => this.readLines(chunk))
    child.stdout.once('end', () => this.disconnect())
    child.stdout.once('close', () => this.disconnect())
    child.once('error', () => this.disconnect())
    child.stdin.on('error', () => this.disconnect())
    child.stdout.on('error', () => this.disconnect())
  }

  get closed() {
    return this.disconnected
  }

  get skillRevision() {
    return this.revision
  }

  bindTool(threadId: string, handler: ToolHandler) {
    if (this.closed) throw new RpcFailure('disconnected')
    if (this.tools.has(threadId)) throw new RpcFailure('invalid')
    this.tools.set(threadId, handler)
    return () => {
      if (this.tools.get(threadId) === handler) this.tools.delete(threadId)
    }
  }

  private async toolCall(id: string | number, params: RpcObject) {
    const handler = typeof params.threadId === 'string' && this.tools.get(params.threadId)
    const denied = { success: false, contentItems: [] }
    try {
      const result = handler ? await handler(params) : denied
      this.notify({ id, result })
    } catch {
      this.notify({ id, result: denied })
    }
  }

  listen(threadId: string) {
    if (this.closed) throw new RpcFailure('disconnected')
    if (this.inboxes.has(threadId)) throw new RpcFailure('invalid')
    const inbox = new NotificationInbox()
    this.inboxes.set(threadId, inbox)
    return { inbox, unsubscribe: () => this.inboxes.delete(threadId) }
  }

  // Bound memory before decoding, even if the peer never sends a newline.
  private readLines(chunk: Buffer) {
    let offset = 0
    while (offset < chunk.length && !this.closed) {
      const end = chunk.indexOf(10, offset)
      const part = chunk.subarray(offset, end < 0 ? chunk.length : end)
      if (!this.dropping) this.append(part)
      if (end < 0) return
      if (!this.dropping) this.receive(this.line.toString('utf8', 0, this.used))
      this.used = 0
      this.dropping = false
      this.lineLimit = maxLineBytes
      if (this.line.length > 65_536) this.line = Buffer.alloc(0)
      offset = end + 1
    }
  }

  private append(part: Buffer) {
    const size = this.used + part.length
    if (size > this.lineLimit) {
      const id = responseId(this.line, this.used, part)
      const pending = id === undefined ? undefined : this.pending.get(id)
      this.lineLimit = pending?.maxBytes ?? maxLineBytes
      if (size > this.lineLimit) {
        // Uncorrelated frames (e.g. large dynamic tool echoes) have no pending
        // request. Skip their remainder instead of failing other threads.
        pending?.reject(new RpcFailure('oversized'))
        this.dropping = true
        this.line = Buffer.alloc(0)
        return
      }
    }
    if (size > this.line.length) {
      const capacity = Math.min(this.lineLimit, Math.max(4096, size, this.line.length * 2))
      const next = Buffer.allocUnsafe(capacity)
      this.line.copy(next, 0, 0, this.used)
      this.line = next
    }
    part.copy(this.line, this.used)
    this.used = size
  }

  private receive(line: string) {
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
        if (message.method === 'item/tool/call') {
          // turn/start and its first tool call may arrive in the same stdout chunk.
          setImmediate((id) => void this.toolCall(id, params), message.id)
          return
        }
        this.notify({ id: message.id, error: { code: -32601, message: 'Unsupported server request' } })
      } else if (message.method === 'skills/changed') {
        this.revision++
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
        maxBytes: method === 'skills/list' || method === 'thread/turns/list' ? maxListBytes : maxLineBytes,
        resolve: (result) => finish(() => resolve(result)),
        reject: (error) => finish(() => reject(error)),
      })
      this.notify({ id, method, params })
    })
  }

  private disconnect(error = new RpcFailure('disconnected'), endInput = false) {
    if (this.closed) return
    this.disconnected = true
    this.line = Buffer.alloc(0)
    if (endInput) {
      this.child.stdin.end()
    } else {
      this.child.stdin.destroy()
      this.child.kill()
    }
    for (const pending of this.pending.values()) pending.reject(error)
    for (const inbox of this.inboxes.values()) inbox.fail(error)
    this.inboxes.clear()
    this.tools.clear()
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
