import type { IncomingMessage, ServerResponse } from 'node:http'
import { ServiceError as HttpError } from '../../service-error.js'

export { HttpError }

const maxJsonBytes = 128 * 1024
const loopbackAuthorities = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i

export function validateRequestOrigin(request: IncomingMessage, publicOrigin?: string) {
  const host = request.headers.host
  const expected = publicOrigin ? new URL(publicOrigin) : null
  if (!host || (expected ? host !== expected.host : !loopbackAuthorities.test(host))) {
    throw new HttpError('FORBIDDEN', 403)
  }
  if (request.method === 'GET' || request.method === 'HEAD') return
  if (request.headers['sec-fetch-site'] === 'cross-site') throw new HttpError('FORBIDDEN', 403)
  const origin = request.headers.origin
  const allowedOrigin = expected?.origin ?? `http://${host}`
  if (origin && origin !== allowedOrigin) throw new HttpError('FORBIDDEN', 403)
}

export async function readJson(request: IncomingMessage): Promise<unknown> {
  if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new HttpError('INVALID_CONTENT_TYPE', 415)
  }
  if (Number(request.headers['content-length']) > maxJsonBytes) {
    request.resume()
    throw new HttpError('REQUEST_TOO_LARGE', 413)
  }
  let bytes = 0
  const chunks: Buffer[] = []
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    bytes += chunk.length
    if (bytes > maxJsonBytes) {
      request.resume()
      throw new HttpError('REQUEST_TOO_LARGE', 413)
    }
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new HttpError('INVALID_INPUT', 400)
  }
}

export function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(JSON.stringify(body))
}

export function success(response: ServerResponse, data: unknown, status = 200) {
  json(response, status, { success: true, data })
}

export function boundedInteger(value: string | null, defaultValue: number, min: number, max: number) {
  if (value === null) return defaultValue
  if (!/^\d+$/.test(value)) throw new HttpError('INVALID_INPUT', 400)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw new HttpError('INVALID_INPUT', 400)
  return parsed
}

export function idempotencyKey(request: IncomingMessage) {
  const key = request.headers['idempotency-key']
  if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) {
    throw new HttpError('IDEMPOTENCY_KEY_REQUIRED', 400)
  }
  return key
}

const messages: Record<string, string> = {
  INVALID_INPUT: '请求参数不正确。',
  INVALID_CONTENT_TYPE: '此接口接收 JSON 请求。',
  REQUEST_TOO_LARGE: '请求内容过大。',
  FORBIDDEN: '无法访问此资源。',
  NOT_FOUND: '找不到此资源。',
  AUTH_REQUIRED: '需要登录后继续。',
  TURN_ACTIVE: '当前会话有回合正在运行。',
  IDEMPOTENCY_KEY_REQUIRED: '提交消息需要有效的幂等键。',
  IDEMPOTENCY_CONFLICT: '此幂等键已用于其他请求。',
  CURSOR_EXPIRED: '事件游标已过期，请刷新会话。',
  INVALID_CURSOR: '游标无效，请刷新后重试。',
  INVALID_RETRY: '只能重试当前聊天最近一次失败的回合。',
  PROVIDER_UNAVAILABLE: '当前执行后端不可用。',
  EXPERT_UNAVAILABLE: '该专家不可用。',
  PLUGIN_UNAVAILABLE: '当前执行环境未启用该插件。',
  ATTACHMENT_NOT_READY: '当前执行环境无法读取选中的文件。',
  CAPABILITY_UNAVAILABLE: '当前执行环境未启用此能力。',
  STREAM_LIMIT: '当前会话订阅过多，请关闭其他窗口后重试。',
  INTERNAL_ERROR: '服务暂时无法处理请求。',
}

export function publicError(code: string, requestId: string, activeTurnId?: string) {
  return { code, message: Object.hasOwn(messages, code) ? messages[code] : '无法完成该请求。', requestId, activeTurnId }
}
