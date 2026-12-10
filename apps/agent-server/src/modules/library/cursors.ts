import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { libraryIdSchema } from '@agent-server/protocol'
import type { CatalogQuery, CursorPosition } from '../../adapters/persistence/library-catalog.js'
import { ServiceError } from '../../service-error.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'

const nonceBytes = 12
const tagBytes = 16

export function catalogCursorScope(actor: Actor, { view, sourceId, spaceId, q, type }: CatalogQuery) {
  return Buffer.from(JSON.stringify(['library.page.v2', actor.workspaceId, actor.userId, view, sourceId, spaceId, q, type]))
}

export function createCatalogCursors(key: Uint8Array = randomBytes(32)) {
  if (key.byteLength !== 32) throw new Error('Expected 32-byte library cursor key')
  return {
    read(value: string | undefined, scope: Buffer): CursorPosition | undefined {
      if (value === undefined) return undefined
      try {
        const packed = Buffer.from(value, 'base64url')
        if (packed.toString('base64url') !== value || packed.byteLength <= nonceBytes + tagBytes) throw new Error('Invalid cursor')
        const decipher = createDecipheriv('aes-256-gcm', key, packed.subarray(0, nonceBytes))
        decipher.setAAD(scope)
        decipher.setAuthTag(packed.subarray(nonceBytes, nonceBytes + tagBytes))
        const [time, id] = Buffer.concat([decipher.update(packed.subarray(nonceBytes + tagBytes)), decipher.final()]).toString().split('/')
        const parsedId = libraryIdSchema.safeParse(id)
        if (time && parsedId.success) return { time, id: parsedId.data }
      } catch {
        throw new ServiceError('INVALID_CURSOR', 400)
      }
      throw new ServiceError('INVALID_CURSOR', 400)
    },
    encode(position: CursorPosition, scope: Buffer) {
      const nonce = randomBytes(nonceBytes)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(scope)
      const encrypted = Buffer.concat([cipher.update([position.time, position.id].join('/'), 'utf8'), cipher.final()])
      return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url')
    },
  }
}
