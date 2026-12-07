import { createHash } from 'node:crypto'
import { libraryUploadFormat } from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'

export interface LibraryBlobStore {
  put(versionId: string, bytes: Uint8Array): Promise<void>
  get(versionId: string): Promise<Uint8Array | undefined>
  remove(versionId: string): Promise<void>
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

function hasOfficeParts(bytes: Buffer, mainPart: string) {
  // Check for the expected archive members without opening or decompressing the upload.
  return bytes.subarray(0, 4).toString('hex') === '504b0304'
    && bytes.includes('[Content_Types].xml') && bytes.includes(mainPart)
}

function matchesFormat(bytes: Buffer, extension: string) {
  switch (extension) {
    case '.docx': return hasOfficeParts(bytes, 'word/document.xml')
    case '.pptx': return hasOfficeParts(bytes, 'ppt/presentation.xml')
    case '.xlsx': return hasOfficeParts(bytes, 'xl/workbook.xml')
    case '.pdf': return bytes.subarray(0, 5).toString('latin1') === '%PDF-'
    case '.png': return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    case '.jpg':
    case '.jpeg': return bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
    case '.webp': return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP'
    default: return true
  }
}

export function parseLibraryUpload(name: string, contentBase64: string) {
  const format = libraryUploadFormat(name)
  if (!format || /[\\/\u0000-\u001f\u007f]/u.test(name)) {
    throw new ServiceError('INVALID_INPUT', 400)
  }
  const bytes = Buffer.from(contentBase64, 'base64')
  const { type, canRead, extension, maxBytes } = format
  if (bytes.byteLength > maxBytes) throw new ServiceError('REQUEST_TOO_LARGE', 413)
  if (!bytes.byteLength || bytes.toString('base64') !== contentBase64 || !matchesFormat(bytes, extension)) {
    throw new ServiceError('INVALID_INPUT', 400)
  }
  if (canRead) decodeLibraryText(bytes)
  return { bytes, type, canRead }
}
