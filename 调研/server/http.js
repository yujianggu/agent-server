import { createServer as createHttpServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { createStore, publicChat } from './store.js'
import { recoverChat, runTurn } from './turns.js'

const files = new Map([
  ['/', ['../web/index.html', 'text/html']],
  ['/app.js', ['../web/app.js', 'text/javascript']],
  ['/sse.js', ['../web/sse.js', 'text/javascript']],
  ['/styles.css', ['../web/styles.css', 'text/css']],
  ['/marked.js', ['../node_modules/marked/lib/marked.esm.js', 'text/javascript']],
  ['/purify.js', ['../node_modules/dompurify/dist/purify.es.mjs', 'text/javascript']],
])

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function json(response, status, result) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(result))
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) {
    throw new HttpError(415, '请求须使用 JSON 格式。')
  }
  let size = 0
  const chunks = []
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 65_536) {
      request.resume()
      throw new HttpError(413, '请求内容过长。')
    }
    chunks.push(chunk)
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error()
    return body
  } catch {
    throw new HttpError(400, '请求内容格式有误。')
  }
}

function checkedText(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) {
    throw new HttpError(400, '请输入内容，长度最多为 ' + limit + ' 个字符。')
  }
  return value.trim()
}

function allowLocalOrigin(request) {
  const port = request.socket.localPort
  const hosts = ['127.0.0.1:' + port, 'localhost:' + port]
  if (port === 80) hosts.push('127.0.0.1', 'localhost')
  const { host, origin, 'sec-fetch-site': site } = request.headers
  if (!hosts.includes(host) || (origin && origin !== 'http://' + host) || site === 'cross-site') {
    throw new HttpError(403, '仅允许从本机界面访问。')
  }
}

export function createServer({ directory, providers, timeoutMs = 180_000 }) {
  const store = createStore(directory)
  const active = new Map()
  const server = createHttpServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    try {
      allowLocalOrigin(request)
      const url = new URL(request.url, 'http://localhost')
      const path = url.pathname
      if (path.startsWith('/api/')) {
        await api(request, response, url, { store, providers, active, timeoutMs })
      } else if (request.method === 'GET' && files.has(path)) {
        const [file, type] = files.get(path)
        const content = await readFile(new URL(file, import.meta.url))
        response.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
        response.end(content)
      } else {
        throw new HttpError(404, '页面不存在。')
      }
    } catch (error) {
      if (response.destroyed) return
      if (response.headersSent) {
        response.end()
      } else {
        json(response, error.status || 500, { error: error instanceof HttpError ? error.message : '服务暂时无法处理请求。' })
      }
    }
  })
  server.on('close', () => {
    for (const { controller } of active.values()) controller.abort('disconnect')
  })
  return server
}

async function api(request, response, url, options) {
  const { store, providers, active } = options
  const { method } = request
  const path = url.pathname
  if (method === 'GET' && path === '/api/providers') {
    return json(response, 200, Object.entries(providers).map(([id, provider]) => ({
      id, label: provider.label, available: provider.available, configuration: provider.configuration,
    })))
  }
  if (path === '/api/chats') {
    if (method === 'GET') {
      const query = (url.searchParams.get('q') || '').trim().slice(0, 200).toLowerCase()
      return json(response, 200, store.list(query))
    }
    if (method === 'POST') {
      const { provider } = await readJson(request)
      if (typeof provider !== 'string' || !Object.hasOwn(providers, provider)) {
        throw new HttpError(400, '请选择有效的后端。')
      }
      requireProvider(providers[provider])
      return json(response, 201, publicChat(store.create(provider)))
    }
  }

  const match = /^\/api\/chats\/([\da-f-]+)(?:\/(turns|stop))?$/.exec(path)
  if (!match) throw new HttpError(404, '接口不存在。')
  const [, id, action] = match
  const body = ['POST', 'PATCH'].includes(method) ? await readJson(request) : undefined
  const stored = store.get(id)
  if (!stored) throw new HttpError(404, '该对话已不存在。')
  const running = active.get(id)
  const chat = running ? stored : recoverChat(stored)

  if (!action && method === 'GET') return json(response, 200, publicChat(chat))
  if (action === 'stop' && method === 'POST') {
    if (typeof body.turnId !== 'string') throw new HttpError(400, '请选择要停止的回复。')
    const accepted = Boolean(running && running.id === body.turnId)
    if (accepted) running.controller.abort('user')
    return json(response, 202, { accepted })
  }
  if (running) throw new HttpError(409, '请等当前回复结束或停止生成。')
  if (!action && method === 'PATCH') {
    const title = checkedText(body.title, 100)
    return json(response, 200, publicChat(store.save({ ...chat, title })))
  }
  if (!action && method === 'DELETE') {
    store.remove(id)
    response.writeHead(204).end()
    return
  }
  if (action === 'turns' && method === 'POST') {
    const content = checkedText(body.content, 16_000)
    const adapter = providers[chat.provider]
    requireProvider(adapter)
    return runTurn({ ...options, chat, content, adapter, response })
  }
  throw new HttpError(405, '此接口不支持该请求方式。')
}

function requireProvider(provider) {
  if (!provider?.available) throw new HttpError(503, provider?.configuration || '后端尚未配置。')
}
