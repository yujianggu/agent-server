import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import { createBosConnector, isBosStorageKey, type BosReadConnectorOptions } from './bos.js'
import { unavailable } from './http.js'
import type { VendorConnector, VendorFile } from './vendor.js'

export interface BosMount {
  id: string
  label: string
  options: BosReadConnectorOptions
}

const mountId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/
const base64url = /^[A-Za-z0-9_-]*$/
const objectLimit = 4_608
const cursorLimit = 2_048
const decoder = new TextDecoder('utf-8', { fatal: true })
const invalid = () => new ServiceError('INVALID_INPUT', 400)
const missing = () => new ServiceError('NOT_FOUND', 404)
const invalidCursor = () => new ServiceError('INVALID_CURSOR', 400)

function qualify(id: string, value: string): string {
  return `${id}.${Buffer.from(value, 'utf8').toString('base64url')}`
}

function unqualify(value: string, forCursor = false) {
  const error = forCursor ? invalidCursor : invalid
  const separator = value.indexOf('.')
  if (separator < 1 || value.length > (forCursor ? cursorLimit : objectLimit)) throw error()
  const id = value.slice(0, separator)
  const encoded = value.slice(separator + 1)
  if (!mountId.test(id) || !base64url.test(encoded) || (!forCursor && !encoded)) throw error()
  try {
    const bytes = Buffer.from(encoded, 'base64url')
    if (bytes.toString('base64url') === encoded) return { id, value: decoder.decode(bytes) }
  } catch { /* Reject malformed encodings before routing the request. */ }
  throw error()
}

function intersection(configuredPrefix: string, requestedPrefix: string): string | null {
  if (configuredPrefix.startsWith(requestedPrefix)) return configuredPrefix
  return requestedPrefix.startsWith(configuredPrefix) ? requestedPrefix : null
}

type MountedConnector = {
  id: string
  label: string
  prefix: string
  authorize: BosReadConnectorOptions['authorize']
  connector: ReturnType<typeof createBosConnector>
}

type BrowsableMount = { binding: MountedConnector; prefix: string }

async function canUse(binding: MountedConnector, actor: Actor): Promise<boolean> {
  try { return await binding.authorize(actor) === true } catch { throw unavailable() }
}

export function createMultiBosConnector(mounts: readonly BosMount[]): VendorConnector {
  if (!mounts.length || mounts.length > 16) throw invalid()
  const configured = new Map<string, MountedConnector>()
  for (const { id, label, options } of mounts) {
    const name = label.trim()
    if (!mountId.test(id) || id !== id.trim() || configured.has(id) || !name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) throw invalid()
    configured.set(id, { id, label: name, prefix: options.prefix, authorize: options.authorize, connector: createBosConnector({ ...options }) })
  }

  async function forObject(actor: Actor, locator: string) {
    // The old canonical BOS locator is meaningful only for the explicitly configured default binding.
    const target = locator.startsWith('bos://') ? { id: 'default', value: locator } : unqualify(locator)
    const binding = configured.get(target.id)
    if (!binding || !await canUse(binding, actor)) throw missing()
    return { binding, key: target.value }
  }

  async function browse(actor: Actor, cursor: string | undefined, limit: number, prefix: string) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (prefix && !isBosStorageKey(prefix))) throw invalid()
    const bindings = [...configured.values()]
    const permitted = await Promise.all(bindings.map(binding => canUse(binding, actor)))
    if (!permitted.includes(true)) throw new ServiceError('FORBIDDEN', 403)
    const available = bindings.flatMap((binding, index): BrowsableMount[] => {
      const scopedPrefix = intersection(binding.prefix, prefix)
      return permitted[index] && scopedPrefix !== null ? [{ binding, prefix: scopedPrefix }] : []
    })

    const continuation = cursor === undefined ? undefined : unqualify(cursor, true)
    let marker = continuation?.value || undefined
    let index = continuation ? available.findIndex(({ binding }) => binding.id === continuation.id) : 0
    if (index < 0) throw invalidCursor()

    const files: VendorFile[] = []
    while (index < available.length && files.length < limit) {
      const { binding, prefix: scopedPrefix } = available[index]!
      const remainder = limit - files.length
      const page = await binding.connector.list(actor, marker, remainder, scopedPrefix)
      if (page.files.length > remainder) throw unavailable()
      files.push(...page.files.map(file => ({
        ...file, locator: qualify(binding.id, file.locator), name: `${binding.label} · ${file.name}`,
      })))
      if (page.nextCursor !== null) return { files, nextCursor: qualify(binding.id, page.nextCursor) }
      index++
      marker = undefined
    }
    const nextMount = available[index]
    return { files, nextCursor: nextMount ? qualify(nextMount.binding.id, '') : null }
  }

  return {
    kind: 'bos',
    list(actor, cursor, limit = 20, prefix = '') { return browse(actor, cursor, limit, prefix) },
    async inspect(actor, locator) {
      const { binding, key } = await forObject(actor, locator)
      const file = await binding.connector.inspect(actor, key)
      return binding.id === 'default' ? file : { ...file, locator: qualify(binding.id, file.locator) }
    },
    async checkAccess(actor, locator) {
      const { binding, key } = await forObject(actor, locator)
      return binding.connector.checkAccess(actor, key)
    },
    async read(actor, locator, expected) {
      const { binding, key } = await forObject(actor, locator)
      return binding.connector.read(actor, key, expected)
    },
    async download(actor, locator, expected) {
      const { binding, key } = await forObject(actor, locator)
      return binding.connector.download(actor, key, expected)
    },
  }
}
