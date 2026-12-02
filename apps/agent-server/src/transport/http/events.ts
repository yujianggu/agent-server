import type { IncomingMessage, ServerResponse } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import type { Actor, ConversationRepository } from '../../modules/conversations/ports/conversation-repository.js'
import { boundedInteger, HttpError } from './boundary.js'

const maxStreamsPerActor = 8
const heartbeatMs = 15_000
const maxStreamMs = 120_000

export function createEventStream(store: Pick<ConversationRepository, 'events'>, shutdown: AbortSignal, pollMs: number) {
  const streamsByActor = new Map<string, number>()
  return async function stream(
    actor: Actor, id: string, url: URL, request: IncomingMessage, response: ServerResponse,
    isSessionActive?: () => Promise<boolean>, authorizeHistory?: () => Promise<void>,
  ) {
    const actorKey = `${actor.workspaceId}/${actor.userId}`
    const active = streamsByActor.get(actorKey) ?? 0
    if (active >= maxStreamsPerActor) throw new HttpError('STREAM_LIMIT', 429)
    let after = boundedInteger(url.searchParams.get('after') ?? request.headers['last-event-id']?.toString() ?? null, 0, 0, Number.MAX_SAFE_INTEGER)
    streamsByActor.set(actorKey, active + 1)
    const controller = new AbortController()
    const cancel = () => controller.abort()
    const deadline = setTimeout(cancel, maxStreamMs)
    response.once('close', cancel)
    shutdown.addEventListener('abort', cancel, { once: true })
    if (shutdown.aborted) cancel()

    try {
      // Authorize and validate before sending headers so an expired cursor can return 410.
      let batch = await store.events(actor, id, after)
      if (authorizeHistory) await authorizeHistory()
      else if (isSessionActive && !await isSessionActive()) throw new HttpError('AUTH_REQUIRED', 401)
      if (controller.signal.aborted) return
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
        'X-Content-Type-Options': 'nosniff',
      })
      response.flushHeaders()
      let lastWrite = Date.now()
      while (!controller.signal.aborted) {
        for (const event of batch) {
          if (controller.signal.aborted) break
          const writable = response.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
          after = event.seq
          lastWrite = Date.now()
          if (!writable) {
            await once(response, 'drain', { signal: controller.signal })
            break
          }
        }
        if (controller.signal.aborted) break
        if (Date.now() - lastWrite >= heartbeatMs) {
          if (!response.write(': heartbeat\n\n')) await once(response, 'drain', { signal: controller.signal })
          lastWrite = Date.now()
        }
        if (!batch.length) await delay(pollMs, undefined, { signal: controller.signal })
        if (controller.signal.aborted) break
        // Recheck space membership on each poll and source access before releasing a batch.
        batch = await store.events(actor, id, after)
        if (batch.length && authorizeHistory) await authorizeHistory()
        else if (isSessionActive && !await isSessionActive()) break
      }
    } catch (error) {
      if (!controller.signal.aborted && !response.headersSent) throw error
    } finally {
      clearTimeout(deadline)
      response.off('close', cancel)
      shutdown.removeEventListener('abort', cancel)
      const remaining = (streamsByActor.get(actorKey) ?? 1) - 1
      if (remaining) streamsByActor.set(actorKey, remaining)
      else streamsByActor.delete(actorKey)
      if ((controller.signal.aborted || response.headersSent) && !response.destroyed) response.end()
    }
  }
}
