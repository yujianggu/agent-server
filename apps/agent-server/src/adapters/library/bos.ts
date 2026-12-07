import { createHmac } from 'node:crypto'
import { posix } from 'node:path'
import { libraryFileSizeLimit } from '@agent-server/protocol'
import { z } from 'zod'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import { assertVendorSuccess, boundedBytes, boundedJson, discardBody, maxLibraryTextBytes, tooLarge, unavailable, vendorRequest } from './http.js'
import type { VendorConnector, VendorFile } from './vendor.js'

export interface BosConnectionOptions {
  endpoint: string
  bucket: string
  prefix: string
  accessKeyId: string
  secretAccessKey: string
  securityToken?: string
  fetch?: typeof fetch
  now?: () => Date
}

export interface BosReadConnectorOptions extends BosConnectionOptions {
  authorize(actor: Actor): boolean | Promise<boolean>
}

type Method = 'GET' | 'HEAD' | 'PUT' | 'DELETE'

const maxDownloadBytes = 8 * 1024 * 1024
const maxListingBytes = 384 * 1024
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const revisions = z.tuple([z.string().nullable(), z.string()])
const objectList = z.object({
  isTruncated: z.boolean(), nextMarker: z.string().optional(),
  contents: z.array(z.object({
    key: z.string(), eTag: z.string().optional(),
    size: z.number().int().nonnegative().optional(), lastModified: z.string().optional(),
  })).max(100).optional(),
})
const fileTypes: Record<string, VendorFile['type']> = {
  '.md': 'markdown', '.txt': 'text', '.docx': 'document', '.pdf': 'document',
  '.csv': 'spreadsheet', '.xlsx': 'spreadsheet', '.jpg': 'image', '.jpeg': 'image',
  '.png': 'image', '.webp': 'image', '.pptx': 'slides', '.html': 'site',
}

const invalid = () => new ServiceError('INVALID_INPUT', 400)
const changed = () => new ServiceError('LIBRARY_VERSION_CHANGED', 409)
const hmac = (key: string, input: string) => createHmac('sha256', key).update(input).digest('hex')
const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)

function safeKey(value: string): boolean {
  if (!value || value.startsWith('/') || Buffer.byteLength(value) > 1024 || /[\\\u0000-\u001f\u007f]/.test(value)) return false
  if (value.split('/').some(part => part === '.' || part === '..')) return false
  try { encode(value); return true } catch { return false }
}

export { safeKey as isBosStorageKey }

function objectKey(value: string, prefix: string): string {
  if (!safeKey(value) || !value.startsWith(prefix) || value.endsWith('/')) throw invalid()
  return value
}

function createBosClient({ endpoint, bucket, prefix, accessKeyId, secretAccessKey, securityToken, fetch: fetcher = fetch, now = () => new Date() }: BosConnectionOptions) {
  const match = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.bcebos\.com)\/?$/.exec(endpoint)
  if (!match || match[0] !== endpoint || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) || bucket !== bucket.trim()) throw invalid()
  if (prefix && (!safeKey(prefix) || !prefix.endsWith('/'))) throw invalid()
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(accessKeyId) || !secretAccessKey || secretAccessKey.length > 256) throw invalid()
  if (securityToken !== undefined && !/^[\x21-\x7e]{1,8192}$/.test(securityToken)) throw invalid()
  const host = `${bucket}.${match[1]}`

  async function request(method: Method, key = '', query: Record<string, string> = {}, extraHeaders: Record<string, string> = {}, body?: ArrayBuffer) {
    const pathname = '/' + key.split('/').map(encode).join('/')
    const params = Object.entries(query).map(([name, value]) => `${encode(name)}=${encode(value)}`).sort().join('&')
    const timestamp = now().toISOString().slice(0, 19) + 'Z'
    const headers = new Headers(extraHeaders)
    headers.set('x-bce-date', timestamp)
    if (securityToken) headers.set('x-bce-security-token', securityToken)
    const signed = new Map(headers.entries())
    signed.set('host', host)
    const signedNames = [...signed.keys()].sort()
    const canonicalHeaders = signedNames.map(name => `${encode(name)}:${encode(signed.get(name)!)}`).join('\n')
    const signPrefix = `bce-auth-v1/${accessKeyId}/${timestamp}/180`
    const signature = hmac(hmac(secretAccessKey, signPrefix), [method, pathname, params, canonicalHeaders].join('\n'))
    headers.set('authorization', `${signPrefix}/${signedNames.join(';')}/${signature}`)
    return vendorRequest(fetcher, `https://${host}${pathname}${params ? `?${params}` : ''}`, { method, headers, body })
  }

  return { request, prefix, host }
}

function normalizedEtag(raw: string | null | undefined): string | null {
  if (!raw) return null
  const match = /^(?:"([\x21\x23-\x7e]{1,180})"|([\x21\x23-\x7e]{1,180}))$/.exec(raw)
  return match ? `"${match[1] ?? match[2]}"` : null
}

function versionOf(etag: string | null | undefined, versionId: string | null): string | null {
  const normalized = normalizedEtag(etag)
  if (!normalized || (versionId !== null && !/^[\x21-\x7e]{1,256}$/.test(versionId))) return null
  return JSON.stringify([versionId, normalized])
}

function decodeRevision(raw: string): [string | null, string] {
  if (raw.length > 900) throw changed()
  try {
    const parsed = revisions.parse(JSON.parse(raw))
    if (versionOf(parsed[1], parsed[0]) === raw) return parsed
  } catch { /* A corrupt or unsupported revision has no readable body. */ }
  throw changed()
}

function metadata(key: string, revision: string | null, size: number | undefined, updatedAt?: string): VendorFile {
  const name = posix.basename(key).slice(0, 180)
  const type = fileTypes[posix.extname(key).toLowerCase()] ?? 'file'
  const isText = type === 'markdown' || type === 'text'
  return { locator: key, name, type, revision, updatedAt, canRead: Boolean(revision && isText && (size === undefined || size <= maxLibraryTextBytes)) }
}

function requirePlainObject(response: Response): void {
  if (response.headers.get('x-bce-object-type')?.toLowerCase() !== 'symlink') return
  discardBody(response)
  throw new ServiceError('FORBIDDEN', 403)
}

type BosConnector = VendorConnector & Required<Pick<VendorConnector, 'checkAccess' | 'list' | 'download'>>

export function createBosConnector(options: BosReadConnectorOptions): BosConnector {
  const { request, prefix, host } = createBosClient(options)
  if (typeof options.authorize !== 'function') throw invalid()
  const mount = `bos://${host}/`

  async function authorize(actor: Actor) {
    let allowed: boolean
    try { allowed = await options.authorize(actor) } catch { throw unavailable() }
    if (allowed !== true) throw new ServiceError('FORBIDDEN', 403)
  }

  function keyFor(locator: string): string {
    if (!locator.startsWith('bos://')) return objectKey(locator, prefix)
    if (!locator.startsWith(mount) || locator.length > mount.length + 3 * 1024) throw new ServiceError('NOT_FOUND', 404)
    const encoded = locator.slice(mount.length)
    let key: string
    try { key = decodeURIComponent(encoded) } catch { throw invalid() }
    if (encode(objectKey(key, prefix)) !== encoded) throw invalid()
    return key
  }

  async function head(key: string): Promise<Response> {
    const response = await request('HEAD', key)
    assertVendorSuccess(response)
    requirePlainObject(response)
    return response
  }

  async function contents(key: string, revision: string, limit: number): Promise<Uint8Array> {
    const [version, etag] = decodeRevision(revision)
    const response = await request('GET', key, version === null ? {} : { versionId: version }, { 'if-match': etag })
    if (response.status === 412 || response.status === 404) { discardBody(response); throw changed() }
    assertVendorSuccess(response)
    requirePlainObject(response)
    if (response.status !== 200 || normalizedEtag(response.headers.get('etag')) !== etag || (version !== null && response.headers.get('x-bce-version-id') !== version)) {
      discardBody(response)
      throw changed()
    }
    return boundedBytes(response, limit)
  }

  return {
    kind: 'bos',
    async inspect(actor, locator) {
      await authorize(actor)
      const key = keyFor(locator)
      const response = await head(key)
      const size = response.headers.get('content-length')
      const file = metadata(key, versionOf(response.headers.get('etag'), response.headers.get('x-bce-version-id')),
        size === null ? undefined : Number(size), response.headers.get('last-modified') ?? undefined)
      return { ...file, locator: mount + encode(key) }
    },
    async checkAccess(actor, locator) { await authorize(actor); await head(keyFor(locator)) },
    async list(actor, cursor, limit = 20, requestedPrefix) {
      await authorize(actor)
      const scope = requestedPrefix || prefix
      if (scope && (!safeKey(scope) || !scope.startsWith(prefix))) throw invalid()
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid()
      if (cursor && (!safeKey(cursor) || !cursor.startsWith(scope))) throw invalid()
      const response = await request('GET', '', { prefix: scope, maxKeys: String(limit), ...(cursor ? { marker: cursor } : {}) })
      assertVendorSuccess(response)
      const parsed = objectList.safeParse(await boundedJson(response, maxListingBytes))
      if (!parsed.success) throw unavailable()
      const next = parsed.data.isTruncated ? parsed.data.nextMarker : undefined
      if (parsed.data.isTruncated && (!next || next === cursor || !safeKey(next) || !next.startsWith(scope))) throw unavailable()
      const files = (parsed.data.contents ?? [])
        .filter(row => safeKey(row.key) && row.key.startsWith(scope) && !row.key.endsWith('/'))
        .map(row => metadata(row.key, versionOf(row.eTag, null), row.size, row.lastModified))
      return { files, nextCursor: next ?? null }
    },
    async read(actor, locator, { revision }) {
      await authorize(actor)
      const key = keyFor(locator)
      const file = metadata(key, revision, undefined)
      if (!file.canRead) throw new ServiceError('CAPABILITY_UNAVAILABLE', 422)
      const bytes = await contents(key, revision, maxLibraryTextBytes)
      try {
        if (bytes.includes(0)) throw new Error('Invalid text')
        return { name: file.name, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
      } catch {
        throw new ServiceError('CAPABILITY_UNAVAILABLE', 422)
      }
    },
    async download(actor, locator, { revision }) {
      await authorize(actor)
      const key = keyFor(locator)
      const bytes = await contents(key, revision, maxDownloadBytes)
      return { name: posix.basename(key).slice(0, 180), contentType: 'application/octet-stream', bytes }
    },
  }
}

export function createBosLibraryBlobStore(options: BosConnectionOptions) {
  const { request, prefix } = createBosClient(options)
  if (!prefix) throw invalid()

  function keyFor(versionId: string) {
    if (!uuid.test(versionId)) throw invalid()
    return objectKey(prefix + versionId, prefix)
  }

  async function get(versionId: string): Promise<Uint8Array | undefined> {
    const response = await request('GET', keyFor(versionId))
    if (response.status === 404) { discardBody(response); return undefined }
    assertVendorSuccess(response)
    requirePlainObject(response)
    return boundedBytes(response, libraryFileSizeLimit)
  }

  return {
    async put(versionId: string, bytes: Uint8Array): Promise<void> {
      const key = keyFor(versionId)
      if (bytes.length > libraryFileSizeLimit) throw tooLarge()
      const response = await request('PUT', key, {}, {
        'content-type': 'application/octet-stream', 'content-length': String(bytes.length),
        'x-bce-acl': 'private', 'x-bce-forbid-overwrite': 'true',
      }, new Uint8Array(bytes).buffer)
      if (response.status === 409) {
        discardBody(response)
        const existing = await get(versionId)
        if (!existing || !Buffer.from(existing).equals(bytes)) throw changed()
        return
      }
      assertVendorSuccess(response)
      discardBody(response)
    },
    get,
    async remove(versionId: string): Promise<void> {
      const response = await request('DELETE', keyFor(versionId))
      if (response.status !== 404) assertVendorSuccess(response)
      discardBody(response)
    },
  }
}
