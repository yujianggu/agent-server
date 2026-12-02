import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import {
  attachmentExtensions,
  attachmentSizeLimit,
  idSchema,
  type Attachment,
  type FileRef,
  type LibraryFile,
  type Page,
  type UploadAttachmentInput,
} from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import type { AttachmentService, LibrarySource, TextFile } from '../../modules/attachments/ports/attachment-service.js'

const textDecoder = new TextDecoder('utf-8', { fatal: true })
const textExtensions = new Set<string>(attachmentExtensions)
const base64Encoding = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

function validName(name: string) {
  return name.length <= 180 && !name.startsWith('.') && !/[\\/\u0000-\u001f\u007f]/.test(name) && textExtensions.has(extname(name).toLowerCase())
}

function decode(bytes: Uint8Array) {
  if (bytes.includes(0)) throw new Error('Invalid text')
  return textDecoder.decode(bytes)
}

function actorDirectory(root: string, actor: Actor) {
  return join(root, idSchema.parse(actor.workspaceId), idSchema.parse(actor.userId))
}

async function readRegularFile(path: string, limit: number) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const file = await handle.stat()
    if (!file.isFile() || file.size > limit) throw new Error('Unavailable file')
    const buffer = Buffer.alloc(limit + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset > limit) throw new Error('File exceeds limit')
    return buffer.subarray(0, offset)
  } finally {
    await handle.close()
  }
}

async function upload(root: string, actor: Actor, { name, contentBase64 }: UploadAttachmentInput): Promise<Attachment> {
  if (!validName(name) || !base64Encoding.test(contentBase64)) throw new ServiceError('INVALID_INPUT', 400)
  const bytes = Buffer.from(contentBase64, 'base64')
  if (bytes.length > attachmentSizeLimit) throw new ServiceError('INVALID_INPUT', 400)
  let text: string
  try { text = decode(bytes) } catch { throw new ServiceError('INVALID_INPUT', 400) }
  const id = randomUUID()
  const directory = actorDirectory(root, actor)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, id + '.tmp')
  try {
    await writeFile(temporary, JSON.stringify({ name, text }), { flag: 'wx', mode: 0o600 })
    await rename(temporary, join(directory, id + '.json'))
  } finally {
    await rm(temporary, { force: true })
  }
  return { id, name, status: 'ready' }
}

function libraryId(actor: Actor, name: string, bytes: Uint8Array) {
  const hash = createHash('sha256').update(JSON.stringify([actor.workspaceId, actor.userId, name])).update(bytes).digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

async function* libraryFiles(root: string, actor: Actor, q = '', after = '', sources?: ReadonlyMap<string, string>) {
  const directory = await readdir(root, { withFileTypes: true }).catch(() => { throw new ServiceError('ATTACHMENT_NOT_READY', 422) })
  const query = q.toLowerCase()
  const names = directory
    .filter((entry) => entry.isFile() && validName(entry.name) && entry.name > after && entry.name.toLowerCase().includes(query))
    .map((entry) => entry.name)
    .filter((name) => !sources || sources.has(name))
    .sort()
  for (const name of names) {
    try {
      const bytes = await readRegularFile(join(root, name), attachmentSizeLimit)
      const version = createHash('sha256').update(bytes).digest('hex')
      if (!sources || sources.get(name) === version) {
        yield { id: libraryId(actor, name, bytes), name, text: decode(bytes), version }
      }
    } catch {
      // A file may change between reading the directory and opening the file.
    }
  }
}

async function list(root: string | undefined, actor: Actor, q: string, cursor?: string, limit = 20): Promise<Page<LibraryFile>> {
  if (!root) throw new ServiceError('CAPABILITY_UNAVAILABLE', 409)
  const items: LibraryFile[] = []
  for await (const { id, name } of libraryFiles(root, actor, q, cursor)) {
    if (items.length === limit) return { items, nextCursor: items.at(-1)?.name ?? null }
    items.push({ id, name })
  }
  return { items, nextCursor: null }
}

async function uploadedFile(root: string, actor: Actor, id: string): Promise<TextFile> {
  try {
    const path = join(actorDirectory(root, actor), idSchema.parse(id) + '.json')
    const bytes = await readRegularFile(path, attachmentSizeLimit * 6 + 2048)
    const file: unknown = JSON.parse(bytes.toString('utf8'))
    if (typeof file === 'object' && file && 'name' in file && 'text' in file && typeof file.name === 'string' && typeof file.text === 'string') {
      return { name: file.name, text: file.text }
    }
  } catch {
    // Missing or unreadable files have the same response across user scopes.
  }
  throw new ServiceError('ATTACHMENT_NOT_READY', 422)
}

async function resolve(root: string, libraryRoot: string | undefined, actor: Actor, refs: FileRef[]): Promise<TextFile[]> {
  const libraryIds = new Set(refs.filter((ref) => ref.kind === 'library').map((ref) => ref.id))
  const contents = new Map<string, TextFile>()
  if (libraryIds.size && libraryRoot) {
    for await (const { id, name, text } of libraryFiles(libraryRoot, actor)) {
      if (libraryIds.delete(id)) contents.set(id, { name, text })
      if (!libraryIds.size) break
    }
  }
  if (libraryIds.size) throw new ServiceError('ATTACHMENT_NOT_READY', 422)
  return Promise.all(refs.map(async (ref) => {
    if (ref.kind === 'attachment') return uploadedFile(root, actor, ref.id)
    const file = contents.get(ref.id)
    if (!file) throw new ServiceError('ATTACHMENT_NOT_READY', 422)
    return file
  }))
}

export function createAttachmentService({ root, libraryRoot, libraryWorkspaceId }: {
  root: string
  libraryRoot?: string
  libraryWorkspaceId?: string
}): AttachmentService {
  const scopedLibrary = (actor: Actor) => actor.workspaceId === libraryWorkspaceId ? libraryRoot : undefined
  const sourceVersions = (sources: readonly LibrarySource[]) => new Map(sources.map(({ name, version }) => [name, version]))
  return {
    canBrowseLibrary: (actor) => Boolean(scopedLibrary(actor)),
    upload: (actor, input) => upload(root, actor, input),
    list: (actor, q, cursor, limit) => list(scopedLibrary(actor), actor, q, cursor, limit),
    async listLinked(actor, sources) {
      const library = scopedLibrary(actor)
      if (!library || !sources.length) return []
      const items: LibraryFile[] = []
      for await (const { id, name } of libraryFiles(library, actor, '', '', sourceVersions(sources))) items.push({ id, name })
      return items
    },
    async readLibraryFile(actor, id, sources) {
      const library = scopedLibrary(actor)
      if (!library || sources?.length === 0) return undefined
      const versions = sources ? sourceVersions(sources) : undefined
      for await (const file of libraryFiles(library, actor, '', '', versions)) {
        if (file.id === id) return file
      }
      return undefined
    },
    resolve: (actor, refs) => resolve(root, scopedLibrary(actor), actor, refs),
  }
}
