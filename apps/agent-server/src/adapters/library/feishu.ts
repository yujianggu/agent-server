import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import { assertVendorSuccess, boundedJson, maxLibraryTextBytes, tooLarge, unavailable, vendorRequest } from './http.js'
import type { VendorConnector, VendorFile } from './vendor.js'

const apiOrigin = 'https://open.feishu.cn/open-apis'
const maxMetadataBytes = 32 * 1024
const maxContentResponseBytes = 512 * 1024
const deniedCodes = new Set([99991663, 99991668, 99991672, 99991677])
const apiResult = z.object({ code: z.number().int(), data: z.unknown().optional() })
const documentMetadata = z.object({ document: z.object({ title: z.string().trim().min(1) }) })
const baseMetadata = z.object({ app: z.object({ name: z.string().trim().min(1) }) })
const plainContent = z.object({ content: z.string() })

export interface FeishuConnectorOptions {
  tenantHost: string
  getUserAccessToken(actor: Actor): string | null | Promise<string | null>
  fetch?: typeof fetch
}

interface FeishuTarget {
  original: string
  metadataPath: string
  kind: 'document' | 'base'
}

function parseTarget(tenantHost: string, locator: string): FeishuTarget {
  // Match the original path, since URL parsing would otherwise normalize dot segments first.
  const match = /^https:\/\/([a-z0-9.-]+)\/(docx|base)\/([A-Za-z0-9]{1,128})\/?(?:[?#][^\u0000-\u0020\\]*)?$/.exec(locator)
  if (!match || match[0] !== locator || locator.length > 2048 || match[1] !== tenantHost) throw new ServiceError('INVALID_INPUT', 400)
  const kind = match[2] === 'base' ? 'base' : 'document'
  const metadataPath = kind === 'base' ? `/bitable/v1/apps/${match[3]}` : `/docx/v1/documents/${match[3]}`
  return { kind, metadataPath, original: `https://${tenantHost}/${match[2]}/${match[3]}` }
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex')

export function createFeishuConnector({ tenantHost, getUserAccessToken, fetch: fetcher = fetch }: FeishuConnectorOptions): VendorConnector {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.feishu\.cn$/.test(tenantHost) || tenantHost !== tenantHost.trim()) throw new ServiceError('INVALID_INPUT', 400)

  async function tokenFor(actor: Actor): Promise<string> {
    let token: string | null
    try { token = await getUserAccessToken(actor) } catch { throw unavailable() }
    if (!token || !/^[A-Za-z0-9._~+/-]{1,4096}={0,2}$/.test(token) || /^[at]-/.test(token)) throw new ServiceError('FORBIDDEN', 403)
    return token
  }

  async function getJson(pathname: string, token: string, maxBytes: number): Promise<unknown> {
    const response = await vendorRequest(fetcher, apiOrigin + pathname, {
      method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    })
    assertVendorSuccess(response)
    const parsed = apiResult.safeParse(await boundedJson(response, maxBytes))
    if (!parsed.success) throw unavailable()
    if (deniedCodes.has(parsed.data.code)) throw new ServiceError('FORBIDDEN', 403)
    if (parsed.data.code !== 0) throw unavailable()
    return parsed.data.data
  }

  async function nameOf(target: FeishuTarget, token: string): Promise<string> {
    const data = await getJson(target.metadataPath, token, maxMetadataBytes)
    if (target.kind === 'base') {
      const parsed = baseMetadata.safeParse(data)
      if (!parsed.success) throw unavailable()
      return parsed.data.app.name.slice(0, 180)
    }
    const parsed = documentMetadata.safeParse(data)
    if (!parsed.success) throw unavailable()
    return parsed.data.document.title.slice(0, 180)
  }

  async function readDocument(target: FeishuTarget, token: string): Promise<string> {
    const parsed = plainContent.safeParse(await getJson(`${target.metadataPath}/raw_content`, token, maxContentResponseBytes))
    if (!parsed.success) throw unavailable()
    if (Buffer.byteLength(parsed.data.content) > maxLibraryTextBytes) throw tooLarge()
    return parsed.data.content
  }

  return {
    kind: 'feishu',
    async inspect(actor, locator) {
      const target = parseTarget(tenantHost, locator)
      const token = await tokenFor(actor)
      const info: VendorFile = {
        locator: target.original, sourceUrl: target.original, name: await nameOf(target, token),
        type: target.kind, revision: null, canRead: false,
      }
      if (target.kind === 'base') return info
      try {
        return { ...info, revision: digest(await readDocument(target, token)), canRead: true }
      } catch (error) {
        if (error instanceof ServiceError && error.code === 'LIBRARY_CONTENT_TOO_LARGE') return info
        throw error
      }
    },
    async checkAccess(actor, locator) {
      const target = parseTarget(tenantHost, locator)
      await nameOf(target, await tokenFor(actor))
    },
    async read(actor, locator, { revision }) {
      const target = parseTarget(tenantHost, locator)
      if (target.kind !== 'document') throw new ServiceError('CAPABILITY_UNAVAILABLE', 422)
      const token = await tokenFor(actor)
      const name = await nameOf(target, token)
      const text = await readDocument(target, token)
      if (digest(text) !== revision) throw new ServiceError('LIBRARY_VERSION_CHANGED', 409)
      return { name, text }
    },
  }
}
