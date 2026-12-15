import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { managedSkillCommitSchema } from '@agent-server/protocol'
import { boundedBytes, discardBody } from '../../adapters/library/http.js'

// A GitHub archive may cover a whole monorepo. Switch to subtree/blob APIs when it exceeds either bound.
const maxCompressed = 8 * 1024 * 1024
const maxExpanded = 16 * 1024 * 1024
const expand = promisify(gunzip)
const utf8 = new TextDecoder('utf-8', { fatal: true })
type ArchiveEntry = { path: string; type: string; mode: string; size: number; content: Buffer }

function field(bytes: Buffer) {
  const nul = bytes.indexOf(0)
  return utf8.decode(nul < 0 ? bytes : bytes.subarray(0, nul))
}

function octal(bytes: Buffer) {
  const number = field(bytes).trim()
  if (!/^[0-7]+$/.test(number)) throw new Error('Invalid TAR number')
  return Number.parseInt(number, 8)
}

// Git writes the commit ID in the global PAX comment. Long filenames can also appear in per-file headers.
function pax(bytes: Buffer) {
  const fields = new Map<string, string>()
  for (let pos = 0; pos < bytes.length;) {
    const space = bytes.indexOf(32, pos)
    if (space < pos || space - pos > 8) throw new Error('Invalid PAX header')
    const length = Number(bytes.toString('ascii', pos, space))
    const end = pos + length
    if (!Number.isInteger(length) || end <= space + 1 || end > bytes.length || bytes[end - 1] !== 10) throw new Error('Invalid PAX record')
    const text = utf8.decode(bytes.subarray(space + 1, end - 1))
    const equal = text.indexOf('=')
    if (equal < 1) throw new Error('Invalid PAX key')
    fields.set(text.slice(0, equal), text.slice(equal + 1))
    pos = end
  }
  return fields
}

function readGitArchive(data: Buffer, directory: string[]) {
  let commit = ''
  let root = ''
  let nextPath: string | undefined
  const entries: ArchiveEntry[] = []
  const subtree = directory.length ? directory.join('/') + '/' : ''
  for (let pos = 0; pos + 512 <= data.length;) {
    const header = data.subarray(pos, pos + 512)
    if (header.every(byte => byte === 0)) {
      if (data.length - pos < 1024 || !data.subarray(pos).every(byte => byte === 0) || !commit || !root || nextPath !== undefined) return
      const nonempty = new Set(entries.map(entry => entry.path.slice(0, entry.path.lastIndexOf('/') + 1)))
      // Git archives represent submodules as empty directories without their gitlink mode. Consult the tree API for those.
      if (entries.some(entry => entry.type === 'tree' && !nonempty.has(entry.path + '/'))) return
      return { commit, entries }
    }
    if (field(header.subarray(257, 263)) !== 'ustar') return
    const checksum = header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0)
    if (checksum !== octal(header.subarray(148, 156))) return
    const size = octal(header.subarray(124, 136))
    const content = data.subarray(pos + 512, pos + 512 + size)
    if (content.length !== size) return
    pos += 512 + Math.ceil(size / 512) * 512
    const type = String.fromCharCode(header[156]!)
    if (type === 'g' || type === 'x') {
      const fields = pax(content)
      if (type === 'g') {
        if (root || commit || fields.size !== 1) return
        commit = managedSkillCommitSchema.parse(fields.get('comment'))
      } else {
        if (nextPath !== undefined || [...fields.keys()].some(key => !['path', 'mtime', 'atime', 'ctime'].includes(key))) return
        nextPath = fields.get('path')
      }
      continue
    }
    const prefix = field(header.subarray(345, 500))
    const name = nextPath ?? (prefix ? prefix + '/' : '') + field(header.subarray(0, 100))
    nextPath = undefined
    if (!root) {
      if (type !== '5' || !/^[^/]+\/$/.test(name)) return
      root = name
      continue
    }
    if (!name.startsWith(root)) return
    const relative = name.slice(root.length)
    // Attributes may omit files or rewrite their bytes on export. Use Git objects to preserve the actual skill in that case.
    if (relative.split('/').pop() === '.gitattributes') return
    if (!relative.startsWith(subtree) || relative === subtree) continue
    const path = relative.slice(subtree.length).replace(/\/$/, '')
    const isDirectory = type === '5'
    if ((isDirectory && size !== 0) || (!isDirectory && type !== '0')) return
    const executable = (octal(header.subarray(100, 108)) & 0o111) !== 0
    entries.push({ path, type: isDirectory ? 'tree' : 'blob', mode: isDirectory ? '040000' : executable ? '100755' : '100644', size, content })
  }
}

// The public GitHub endpoint is fixed; source URLs and upstream response URLs never supply a download host.
export async function githubSkillArchive(repository: string, directory: string[], ref: string, signal: AbortSignal, pluginScan = false) {
  const target = 'https://codeload.github.com/' + repository + '/tar.gz/' + ref.split('/').map(encodeURIComponent).join('/')
  try {
    const response = await fetch(target, { signal: AbortSignal.any([signal, AbortSignal.timeout(pluginScan ? 30_000 : 12_000)]),
      redirect: 'error', credentials: 'omit' })
    if (!response.ok) {
      discardBody(response)
      return
    }
    const packed = await boundedBytes(response, pluginScan ? 48 * 1024 * 1024 : maxCompressed)
    const data = await expand(packed, { maxOutputLength: pluginScan ? 96 * 1024 * 1024 : maxExpanded })
    return readGitArchive(data, directory)
  } catch {
    // Large repositories, unsupported archive features and CDN failures are resolved through the repository API.
    if (signal.aborted) signal.throwIfAborted()
    return
  }
}
