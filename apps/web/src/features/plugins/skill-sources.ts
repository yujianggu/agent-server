export interface SkillSourceFile {
  path: string
  contents: Blob
  executable?: boolean
}

export interface SkillSources {
  root: string
  files: readonly SkillSourceFile[]
  directories?: readonly string[]
}

export const skillEntryPath = 'SKILL.md'
export const standardSkillDirectories = ['agents', 'assets', 'references', 'scripts'] as const

export function initializeSkillSources(sources: SkillSources, summary: string, title = sources.root): SkillSources {
  if (sources.files.length || sources.directories?.length) throw new Error('此技能已有源文件或目录。')
  const name = sources.root.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'my-skill'
  const heading = title.replace(/\s+/g, ' ').trim()
  const entry = `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(summary)}\n---\n\n# ${heading}\n`
  return { ...sources, directories: standardSkillDirectories, files: [
    { path: skillEntryPath, contents: new Blob([entry], { type: 'text/markdown;charset=utf-8' }) },
    { path: 'LICENSE.txt', contents: new Blob([], { type: 'text/plain;charset=utf-8' }) },
  ] }
}

const maxFileBytes = 1024 * 1024
const maxArchiveBytes = 8 * maxFileBytes
const maxArchiveEntries = 220
const utf8 = new TextDecoder('utf-8', { fatal: true })
const imageMimeTypes = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'], ['gif', 'image/gif'], ['svg', 'image/svg+xml'],
])

export function skillSourceFileType(path: string) {
  return imageMimeTypes.get(path.split('.').at(-1)?.toLowerCase() ?? '') ?? ''
}

function pathParts(path: string, archive = false) {
  const parts = path.split('/')
  // The outer skill directory and Git's empty-directory marker are stripped on import.
  if (path.length > (archive ? 457 : 192) || parts.length > (archive ? 12 : 10) || /[\\:\p{Cc}\p{Cf}]/u.test(path)
    || parts.some(part => !part || part === '.' || part === '..' || part !== part.trim())) {
    throw new Error('请填写技能目录内的有效相对路径。')
  }
  return parts
}

function registerPath(paths: Map<string, { spelling: string; directory: boolean }>, path: string, directory = false, archive = false) {
  const parts = pathParts(path, archive)
  let spelling = ''
  for (const [index, part] of parts.entries()) {
    spelling = spelling ? spelling + '/' + part : part
    const key = spelling.normalize('NFC').toLowerCase()
    const folder = directory || index < parts.length - 1
    const existing = paths.get(key)
    if (existing && (existing.spelling !== spelling || !existing.directory || !folder)) {
      throw new Error('源文件中存在冲突的文件或目录路径。')
    }
    paths.set(key, { spelling, directory: folder })
  }
}

export function withSkillSourceDirectory(sources: SkillSources, path: string): SkillSources {
  const directories = sources.directories ?? []
  const paths = new Map<string, { spelling: string; directory: boolean }>()
  for (const directory of directories) registerPath(paths, directory, true)
  for (const file of sources.files) registerPath(paths, file.path)
  if (paths.has(path.normalize('NFC').toLowerCase())) throw new Error('源文件中存在冲突的文件或目录路径。')
  registerPath(paths, path, true)
  return { ...sources, directories: [...directories, path] }
}

export function withSkillSourceFile(sources: SkillSources, path: string, text: string, replace = false): SkillSources {
  if (/\0/.test(text)) throw new Error('手动编写的文件须为文本。')
  const existing = sources.files.find(file => file.path === path)
  if (replace && !existing) throw new Error('此文件已不存在，请重新选择。')
  const paths = new Map<string, { spelling: string; directory: boolean }>()
  for (const directory of sources.directories ?? []) registerPath(paths, directory, true)
  for (const file of sources.files) {
    if (!replace || file !== existing) registerPath(paths, file.path)
  }
  registerPath(paths, path)
  const contents = new Blob([text], { type: path.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : 'text/plain;charset=utf-8' })
  const otherBytes = sources.files.reduce((total, file) => total + (replace && file === existing ? 0 : file.contents.size), 0)
  if (contents.size > maxFileBytes || contents.size + otherBytes > maxArchiveBytes) {
    throw new Error('源文件大小超出限制。单个文件最多 1 MB，技能源文件合计最多 8 MB。')
  }
  if (!replace && sources.files.length >= maxArchiveEntries) throw new Error('技能最多包含 220 个源文件。')
  const entry = { ...existing, path, contents }
  return {
    ...sources,
    files: replace ? sources.files.map(file => file === existing ? entry : file) : [...sources.files, entry],
  }
}

export async function readSkillSourceText(file: SkillSourceFile): Promise<string | undefined> {
  if (file.contents.type.startsWith('image/') && file.contents.type !== 'image/svg+xml') return undefined
  const bytes = await file.contents.arrayBuffer()
  try {
    const text = utf8.decode(bytes)
    return /\0/.test(text) ? undefined : text
  } catch {
    return undefined
  }
}

const localSignature = 0x04034b50
const centralSignature = 0x02014b50
const endSignature = 0x06054b50
const descriptorSignature = 0x08074b50
const descriptorFlag = 0x0008

interface ZipEntry {
  path: string
  directory: boolean
  executable: boolean
  name: Uint8Array<ArrayBuffer>
  flags: number
  method: number
  checksum: number
  packedSize: number
  size: number
  offset: number
}

function readEndRecord(view: DataView) {
  const earliest = Math.max(0, view.byteLength - 65_557)
  for (let end = view.byteLength - 22; end >= earliest; end--) {
    if (view.getUint32(end, true) !== endSignature || end + 22 + view.getUint16(end + 20, true) !== view.byteLength) continue
    const count = view.getUint16(end + 10, true)
    const start = view.getUint32(end + 16, true)
    if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true)
      || count !== view.getUint16(end + 8, true) || count > maxArchiveEntries * 2 + 1) {
      throw new Error('请选择单卷技能 ZIP，包内文件和目录数量过多或格式不受支持。')
    }
    if (start + view.getUint32(end + 12, true) !== end) throw new Error('ZIP 目录记录已损坏。')
    return { start, end, count }
  }
  throw new Error('无法读取 ZIP 压缩包。')
}

function readZipEntry(view: DataView<ArrayBuffer>, position: number, end: number) {
  const word = (offset: number) => view.getUint16(position + offset, true)
  const integer = (offset: number) => view.getUint32(position + offset, true)
  if (position + 46 > end || integer(0) !== centralSignature) throw new Error('ZIP 文件目录已损坏。')
  const nameLength = word(28)
  const next = position + 46 + nameLength + word(30) + word(32)
  if (next > end || word(34)) throw new Error('ZIP 文件目录已损坏。')
  const name = new Uint8Array(view.buffer, position + 46, nameLength)
  let path: string
  try { path = utf8.decode(name) }
  catch { throw new Error('ZIP 中的文件路径需采用 UTF-8 编码。') }
  const directory = path.endsWith('/')
  if (directory) path = path.slice(0, -1)
  if ((integer(38) >>> 28) === 0xa) throw new Error('ZIP 不支持符号链接。')
  const flags = word(8)
  const method = word(10)
  if ((flags & ~0x080e) !== 0 || (method !== 0 && method !== 8)) {
    throw new Error('请选择未加密且使用存储或 Deflate 的 ZIP。')
  }
  const entry: ZipEntry = {
    path, directory, executable: word(4) >>> 8 === 3 && ((integer(38) >>> 16) & 0o111) !== 0, name, flags, method, checksum: integer(16),
    packedSize: integer(20), size: integer(24), offset: integer(42),
  }
  return { entry, next }
}

function dataDescriptorEnd(view: DataView, position: number, entry: ZipEntry, stop: number) {
  const matches = (at: number) => at + 12 <= stop && view.getUint32(at, true) === entry.checksum
    && view.getUint32(at + 4, true) === entry.packedSize && view.getUint32(at + 8, true) === entry.size
  if (position + 16 <= stop && view.getUint32(position, true) === descriptorSignature && matches(position + 4)) {
    return position + 16
  }
  if (matches(position)) return position + 12
  throw new Error('ZIP 文件的大小校验信息已损坏。')
}

function readCompressedData(view: DataView<ArrayBuffer>, entry: ZipEntry, stop: number) {
  const { offset, packedSize, size, name } = entry
  const word = (at: number) => view.getUint16(offset + at, true)
  const integer = (at: number) => view.getUint32(offset + at, true)
  if (offset + 30 > stop || integer(0) !== localSignature || word(6) !== entry.flags || word(8) !== entry.method) {
    throw new Error('ZIP 文件头已损坏。')
  }
  const start = offset + 30 + word(26) + word(28)
  const end = start + packedSize
  if (end > stop || word(26) !== name.length || name.some((byte, index) => byte !== view.getUint8(offset + 30 + index))) {
    throw new Error('ZIP 文件路径或大小与目录记录不符。')
  }
  const hasDescriptor = (entry.flags & descriptorFlag) !== 0
  if (!hasDescriptor && (integer(14) !== entry.checksum || integer(18) !== packedSize || integer(22) !== size)) {
    throw new Error('ZIP 文件的大小或校验信息已损坏。')
  }
  return {
    bytes: new Uint8Array(view.buffer, start, packedSize),
    end: hasDescriptor ? dataDescriptorEnd(view, end, entry, stop) : end,
  }
}

function readZipDirectory(buffer: ArrayBuffer) {
  const view = new DataView(buffer)
  const { start, end, count } = readEndRecord(view)
  const paths = new Map<string, { spelling: string; directory: boolean }>()
  const records = []
  let cursor = start
  let bytes = 0
  for (let index = 0; index < count; index++) {
    const { entry, next } = readZipEntry(view, cursor, end)
    cursor = next
    registerPath(paths, entry.path, entry.directory, true)
    bytes += entry.size
    if (entry.size > maxFileBytes || bytes > maxArchiveBytes || (entry.directory && entry.size !== 0)) {
      throw new Error('ZIP 解压后的大小超出限制。单个文件最多 1 MB，合计最多 8 MB。')
    }
    records.push({ ...entry, ...readCompressedData(view, entry, start) })
  }
  if (cursor !== end) throw new Error('ZIP 文件目录已损坏。')
  const ordered = [...records].sort((left, right) => left.offset - right.offset)
  if (ordered.some((entry, index) => index > 0 && entry.offset < ordered[index - 1]!.end)) {
    throw new Error('ZIP 文件内容的区间冲突。')
  }
  return records.filter(entry => entry.path !== '__MACOSX' &&
    !entry.path.startsWith('__MACOSX/') && !entry.path.split('/').includes('.DS_Store'))
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
  return value
})

function checksum(bytes: Uint8Array) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]!
  return (crc ^ 0xffffffff) >>> 0
}

async function inflate(bytes: Uint8Array<ArrayBuffer>, size: number) {
  let stream: DecompressionStream
  try { stream = new DecompressionStream('deflate-raw') }
  catch { throw new Error('当前浏览器无法解压 Deflate ZIP。请换用支持的浏览器。') }
  let packedOffset = 0
  // Bound each native transform input and let the decoder pull chunks on demand.
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      const end = Math.min(packedOffset + 1024, bytes.byteLength)
      if (end > packedOffset) controller.enqueue(bytes.subarray(packedOffset, end))
      packedOffset = end
      if (end === bytes.byteLength) controller.close()
    },
  }, { highWaterMark: 0 })
  const reader = input.pipeThrough(stream).getReader()
  const output = new Uint8Array(size)
  let offset = 0
  try {
    for (;;) {
      const { done, value } = await reader.read().catch(() => { throw new Error('ZIP 压缩的数据已损坏。') })
      if (done) break
      if (offset + value.byteLength > size) throw new Error('ZIP 解压后的大小与目录记录不符。')
      output.set(value, offset)
      offset += value.byteLength
    }
  } finally {
    // Cancel a partially read stream if the directory understated the output size.
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  if (offset !== size) throw new Error('ZIP 解压后的大小与目录记录不符。')
  return output
}

export async function importSourceArchive(file: File, entryPath: string, missingEntryMessage: string): Promise<SkillSources> {
  // Allow ZIP headers and filenames in addition to the uncompressed source budget.
  if (!/\.zip$/i.test(file.name) || file.size > maxArchiveBytes + 512 * 1024) throw new Error('请选择源文件总大小不超过 8 MB 的 ZIP 压缩包。')
  const records = readZipDirectory(await file.arrayBuffer())
  let root = file.name.slice(0, -4) || 'skill'
  let prefix = ''
  if (!records.some(entry => !entry.directory && entry.path === entryPath)) {
    const folder = records[0]?.path.split('/')[0]
    if (!folder || !records.every(entry => (entry.directory && entry.path === folder) || entry.path.startsWith(folder + '/'))
      || !records.some(entry => !entry.directory && entry.path === folder + '/' + entryPath)) {
      throw new Error(missingEntryMessage)
    }
    root = folder
    prefix = folder + '/'
  }
  const files: SkillSourceFile[] = []
  const directories = new Set<string>()
  const paths = new Map<string, { spelling: string; directory: boolean }>()
  for (const entry of records) {
    const path = entry.path.slice(prefix.length)
    if (entry.directory) {
      if (path) {
        registerPath(paths, path, true)
        directories.add(path)
      }
      continue
    }
    const bytes = entry.method === 0 ? entry.bytes : await inflate(entry.bytes, entry.size)
    if (bytes.length !== entry.size) throw new Error('ZIP 文件大小与目录记录不符。')
    if (checksum(bytes) !== entry.checksum) throw new Error('ZIP 文件内容校验失败。')
    if (path.split('/').at(-1) === '.gitkeep' && !bytes.length) {
      const parent = path.split('/').slice(0, -1).join('/')
      if (parent) {
        registerPath(paths, parent, true)
        directories.add(parent)
      }
      continue
    }
    registerPath(paths, path)
    const type = imageMimeTypes.get(path.split('.').pop()?.toLowerCase() ?? '')
    files.push({ path, contents: new Blob([bytes], { type }), executable: entry.executable })
  }
  if (paths.size > maxArchiveEntries) throw new Error('技能源文件和目录合计最多 220 个。')
  return { root, files, directories: [...directories] }
}

export async function importSkillArchive(file: File): Promise<SkillSources> {
  const sources = await importSourceArchive(file, skillEntryPath, '压缩包需包含一个技能，且根目录下须有 SKILL.md。')
  const skillFile = sources.files.find(file => file.path === skillEntryPath)
  if (!skillFile || !(await readSkillSourceText(skillFile))?.trim()) throw new Error('SKILL.md 需为非空的 UTF-8 文本。')
  return sources
}

// Apply the same limits to the combined tree as to an uploaded archive.
export function appendSourceDirectory(base: SkillSources, path: string, child: SkillSources): SkillSources {
  const paths = new Map<string, { spelling: string; directory: boolean }>()
  for (const directory of base.directories ?? []) registerPath(paths, directory, true)
  for (const file of base.files) registerPath(paths, file.path)
  if (paths.has(path.normalize('NFC').toLowerCase())) throw new Error(`目录 ${path} 已存在，请先核对并移除冲突的技能。`)
  registerPath(paths, path, true)
  const directories = (child.directories ?? []).map(directory => path + '/' + directory)
  const files = child.files.map(file => ({ ...file, path: path + '/' + file.path }))
  for (const directory of directories) registerPath(paths, directory, true)
  for (const file of files) registerPath(paths, file.path)
  if (paths.size > maxArchiveEntries) throw new Error('插件源文件和目录合计最多 220 个。')
  const combined = [...base.files, ...files]
  if (combined.some(file => file.contents.size > maxFileBytes) ||
    combined.reduce((size, file) => size + file.contents.size, 0) > maxArchiveBytes) {
    throw new Error('单个文件最多 1 MB，插件源文件合计最多 8 MB。')
  }
  return { ...base, files: combined, directories: [...(base.directories ?? []), ...directories] }
}
