import { createHash } from 'node:crypto'
import { libraryUploadSizeLimit, type LibraryItemType } from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'

export interface LibraryBlobStore {
  put(versionId: string, bytes: Uint8Array): Promise<void>
  get(versionId: string): Promise<Uint8Array | undefined>
  remove(versionId: string): Promise<void>
}

const types: Readonly<Record<string, LibraryItemType>> = {
  md: 'markdown', txt: 'text', log: 'text', json: 'text', csv: 'spreadsheet',
}

export function libraryDigest(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function decodeLibraryText(bytes: Uint8Array) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new ServiceError('INVALID_INPUT', 400)
  }
}

export function parseLibraryUpload(name: string, contentBase64: string) {
  const extension = name.split('.').at(-1)?.toLowerCase()
  if (!name.includes('.') || !extension || !Object.hasOwn(types, extension) || /[\\/\u0000-\u001f\u007f]/u.test(name)) {
    throw new ServiceError('INVALID_INPUT', 400)
  }
  const bytes = Buffer.from(contentBase64, 'base64')
  if (bytes.byteLength > libraryUploadSizeLimit) throw new ServiceError('REQUEST_TOO_LARGE', 413)
  if (!bytes.byteLength || bytes.toString('base64') !== contentBase64) throw new ServiceError('INVALID_INPUT', 400)
  const type = types[extension]!
  const canRead = type === 'markdown' || type === 'text'
  if (canRead) decodeLibraryText(bytes)
  return { bytes, type, canRead }
}
