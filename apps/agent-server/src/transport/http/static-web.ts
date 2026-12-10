import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, isAbsolute, relative, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { businessDashboardPagePath, conversationReferenceSchema, isExpertPagePath, isLibraryPagePath, taskPagePath } from '@agent-server/protocol'
import { HttpError } from './boundary.js'

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}

function webPath(pathname: string) {
  if (pathname === '/' || pathname === '/login') return 'index.html'
  const conversation = /^\/c\/([^/]+)\/?$/.exec(pathname)
  if (conversation && conversationReferenceSchema.safeParse(conversation[1]).success) return 'index.html'
  if (/^\/(?:chat|plugins|business-systems|auto-skill|vision-processing|intent-recognition(?:\/trigger-history)?)\/?$/.test(pathname)) return 'index.html'
  if (/^\/admin(?:\/skills(?:\/(?:sources|overview))?|\/projects(?:\/[1-9]\d{0,18})?|\/(?:dictionaries|work-directories|settings\/overview|overview))?\/?$/.test(pathname)) return 'index.html'
  if (/^\/projects(?:\/(?:pinned|[1-9]\d{0,18}))?\/?$/.test(pathname)) return 'index.html'
  if (isExpertPagePath(pathname)) return 'index.html'
  if (taskPagePath(pathname) || businessDashboardPagePath(pathname)) return 'index.html'
  if (isLibraryPagePath(pathname)) return 'index.html'
  if (/^\/assets\/[A-Za-z0-9_./-]+$/.test(pathname) && pathname.split('/').every(part => part !== '..' && part !== '.')) return pathname.slice(1)
  if (/^\/(favicon\.ico|favicon\.svg)$/.test(pathname)) return pathname.slice(1)
  throw new HttpError('NOT_FOUND', 404)
}

export async function serveWeb(root: string | undefined, url: URL, request: IncomingMessage, response: ServerResponse) {
  if (!root || (request.method !== 'GET' && request.method !== 'HEAD')) throw new HttpError('NOT_FOUND', 404)
  const relativePath = webPath(url.pathname)
  const type = types[extname(relativePath)]
  if (!type) throw new HttpError('NOT_FOUND', 404)
  const file = await realpath(root).then(async base => {
    const target = await realpath(resolve(base, relativePath))
    const pathFromRoot = relative(base, target)
    if (pathFromRoot.startsWith('..') || isAbsolute(pathFromRoot)) throw new HttpError('NOT_FOUND', 404)
    return target
  }).catch(() => { throw new HttpError('NOT_FOUND', 404) })
  const info = await stat(file)
  if (!info.isFile()) throw new HttpError('NOT_FOUND', 404)
  response.writeHead(200, {
    'Content-Type': type,
    'Content-Length': info.size,
    'Cache-Control': url.pathname === '/login' ? 'no-store' : relativePath.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-src https:; frame-ancestors 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': url.pathname === '/login' ? 'no-referrer' : 'strict-origin-when-cross-origin',
  })
  if (request.method === 'HEAD') response.end()
  else await pipeline(createReadStream(file), response)
}
