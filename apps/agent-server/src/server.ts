import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { AttachmentService } from './modules/attachments/ports/attachment-service.js'
import { createRunner, type ReportEvent } from './modules/turns/application/runner.js'
import type { TurnProvider } from './modules/turns/ports/turn-provider.js'
import { ServiceError } from './service-error.js'
import type { Actor, ConversationRepository } from './modules/conversations/ports/conversation-repository.js'
import type { TurnRepository } from './modules/turns/ports/turn-repository.js'
import { createApi } from './transport/http/api.js'
import { HttpError, json, publicError, success, validateRequestOrigin } from './transport/http/boundary.js'
import { serveWeb } from './transport/http/static-web.js'

type ServerOptions = {
  store: ConversationRepository & TurnRepository & { close(): Promise<void> }
  provider: TurnProvider
  identity(request: IncomingMessage): Actor | null | Promise<Actor | null>
  attachments?: AttachmentService
  publicOrigin?: string
  webRoot?: string
  pollMs?: number
  report?: ReportEvent
}

export function createAgentServer(options: ServerOptions) {
  const { store, provider, webRoot, attachments, publicOrigin } = options
  const report = options.report ?? (() => {})
  const pollMs = options.pollMs ?? 250
  const shutdown = new AbortController()
  const runner = createRunner(store, provider, pollMs, report, attachments)
  const api = createApi({ store, attachments, shutdown: shutdown.signal, pollMs, onStop: runner.stop })
  let closing: Promise<void> | undefined

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const requestId = randomUUID()
    response.setHeader('X-Request-Id', requestId)
    try {
      validateRequestOrigin(request, publicOrigin)
      if (!request.url?.startsWith('/') || request.url.startsWith('//')) throw new HttpError('INVALID_INPUT', 400)
      const url = new URL(request.url, 'http://local.invalid')
      if (request.method === 'GET' && url.pathname === '/api/v1/health') return success(response, { status: 'ready' })
      if (!url.pathname.startsWith('/api/v1/')) {
        if (url.pathname === '/api' || url.pathname.startsWith('/api/')) throw new HttpError('NOT_FOUND', 404)
        return await serveWeb(webRoot, url, request, response)
      }
      const actor = await options.identity(request)
      if (!actor) throw new HttpError('AUTH_REQUIRED', 401)
      await api(actor, url, request, response)
    } catch (error) {
      if (response.destroyed) return
      if (response.headersSent) {
        response.end()
        return
      }
      if (error instanceof ServiceError) {
        json(response, error.status, { success: false, error: publicError(error.code, requestId, error.activeTurnId) })
        return
      }
      report('http.unhandled_error', { requestId })
      json(response, 500, { success: false, error: publicError('INTERNAL_ERROR', requestId) })
    }
  }

  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, (request, response) => {
    void handle(request, response)
  })

  async function start(port = 8787, host = '127.0.0.1') {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    runner.start()
    const bound = server.address() as AddressInfo
    const address = bound.family === 'IPv6' ? `[${bound.address}]` : bound.address
    return `http://${address}:${bound.port}`
  }

  async function stop() {
    shutdown.abort()
    const stopped = new Promise<void>((resolve, reject) => {
      if (!server.listening) return resolve()
      server.close(error => error ? reject(error) : resolve())
    })
    const deadline = setTimeout(() => server.closeAllConnections(), 2_000)
    try {
      await Promise.all([stopped, runner.close()])
    } finally {
      clearTimeout(deadline)
      await store.close()
    }
  }

  return { start, close() { return closing ??= stop() } }
}
