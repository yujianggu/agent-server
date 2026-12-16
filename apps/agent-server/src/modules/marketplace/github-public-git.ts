import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { managedSkillCommitSchema, managedSkillSourceBytes } from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'
import { gitEnvironment } from '../managed-skills/git-auth.js'

const invalid = () => new ServiceError('SKILL_SOURCE_INVALID', 422)
const unavailable = () => new ServiceError('MARKET_REPOSITORY_UNAVAILABLE', 502)
const maxPackBytes = 48 * 1024 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true })
type Entry = { path: string; type: string; mode: string; size?: number; sha?: string }
type Command = (args: string[], limit?: number, input?: string) => Promise<Buffer>

// Only ever access a public github.com HTTPS URL. The temporary bare repository
// has no working tree, hooks, user configuration, helper, askpass or remote credentials.
function command(cwd: string, signal: AbortSignal): Command {
  return (args, limit = 65536, input) => new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const group = process.platform !== 'win32'
    const child = spawn('git', [
      '-c', 'credential.helper=', '-c', 'http.followRedirects=false', '-c', 'core.hooksPath=/dev/null',
      '-c', 'fetch.fsckObjects=true', '-c', 'fetch.unpackLimit=1', '-c', 'gc.auto=0', ...args,
    ], { cwd, detached: group, env: { ...gitEnvironment(), GIT_ALLOW_PROTOCOL: 'https' } })
    let error: unknown
    function abort(reason: unknown) {
      if (error) return
      error = reason
      try {
        if (group && child.pid) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch { child.kill('SIGKILL') }
    }
    const stop = () => abort(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
    const chunks: Buffer[] = []
    let length = 0
    child.stderr.resume()
    child.stdin.on('error', () => abort(unavailable()))
    child.stdout.on('data', (chunk: Buffer) => {
      length += chunk.length
      if (length > limit) abort(invalid())
      else chunks.push(chunk)
    })
    child.once('error', () => abort(unavailable()))
    child.once('close', status => {
      signal.removeEventListener('abort', stop)
      if (error || status !== 0) reject(error ?? unavailable())
      else resolve(Buffer.concat(chunks))
    })
    child.stdin.end(input)
  })
}

async function checkPack(path: string) {
  let bytes = 0
  for (const name of await readdir(path)) {
    // index-pack atomically renames tmp_pack_* on completion.
    try { bytes += (await stat(join(path, name))).size }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
  }
  if (bytes > maxPackBytes) throw invalid()
}

async function fetchCommit(cwd: string, signal: AbortSignal, repository: string, ref: string, pinned: boolean,
  unchangedCommit?: string) {
  const controller = new AbortController()
  const git = command(cwd, AbortSignal.any([signal, controller.signal]))
  const remote = 'https://github.com/' + repository + '.git'
  const branch = 'refs/heads/' + ref
  let revision = pinned ? managedSkillCommitSchema.parse(ref) : undefined
  await git(['init', '--bare', '--template='])
  if (!pinned) await git(['check-ref-format', branch])
  if (!pinned && unchangedCommit) {
    // Check just the advertised ref. If it moved, pin the fetch to this exact revision.
    const output = await git(['ls-remote', '--refs', '--exit-code', '--', remote, branch])
    const [sha, name, extra] = output.toString().trimEnd().split(/\t|\n/)
    if (name !== branch || extra !== undefined) throw unavailable()
    revision = managedSkillCommitSchema.parse(sha)
    if (revision === unchangedCommit) return revision
  }
  const packDir = join(cwd, 'objects', 'pack')
  const timer = setInterval(() => void checkPack(packDir).catch(error => controller.abort(error)), 100)
  try {
    await git(['fetch', '--depth=1', '--no-tags', '--no-recurse-submodules', '--no-auto-maintenance', '--', remote, revision ?? branch])
    await checkPack(packDir)
  } finally {
    clearInterval(timer)
  }
  const commit = managedSkillCommitSchema.parse((await git(['rev-parse', '--verify', 'FETCH_HEAD^{commit}'])).toString().trim())
  if (revision && commit !== revision) throw unavailable()
  return commit
}

function listing(output: Buffer, maxEntries: number): Entry[] {
  const entries: Entry[] = []
  let pos = 0
  while (pos < output.length) {
    const end = output.indexOf(0, pos)
    if (end < pos || entries.length >= maxEntries) throw invalid()
    const match = /^(\d{6}) (blob|tree) ([0-9a-f]{40}) +(-|\d+)\t(.+)$/u.exec(utf8.decode(output.subarray(pos, end)))
    if (!match) throw invalid()
    const [, mode, type, sha, bytes, path] = match
    const size = bytes === '-' ? 0 : Number(bytes)
    if (!Number.isSafeInteger(size)) throw invalid()
    entries.push({ mode: mode!, type: type!, sha, size, path: path! })
    pos = end + 1
  }
  return entries
}

// Read only a package whose modes, paths and sizes were accepted by readFiles.
// Use object IDs, never filenames, on stdin. Verify both framing and each blob.
async function readBlobs(git: Command, entries: Entry[]) {
  if (entries.some(e => !e.sha || !/^[0-9a-f]{40}$/.test(e.sha))) throw invalid()
  const data = await git(['cat-file', '--batch'], managedSkillSourceBytes + 80 * entries.length,
    entries.map(e => e.sha + '\n').join(''))
  let pos = 0
  const blobs = new Map<string, Buffer>()
  for (const { sha, size } of entries) {
    const header = Buffer.from(sha + ' blob ' + size + '\n')
    if (!data.subarray(pos, pos + header.length).equals(header)) throw unavailable()
    pos += header.length
    const body = data.subarray(pos, pos + size!)
    pos += size!
    if (data[pos++] !== 10 || createHash('sha1').update('blob ' + size + '\0').update(body).digest('hex') !== sha) throw unavailable()
    blobs.set(sha!, body)
  }
  if (pos !== data.length) throw unavailable()
  return blobs
}

async function snapshot(git: Command, commit: string, directory: string[], limit: number) {
  const tree = directory.length ? commit + ':' + directory.join('/') : commit
  const entries = listing(await git(['ls-tree', '-rtzl', tree], limit * 1152), limit)
  let cache = new Map<string, Buffer>()
  return {
    commit, entries,
    async preload(blobs: Entry[]) { cache = await readBlobs(git, blobs) },
    async read(entry: Entry) {
      const body = cache.get(entry.sha!)
      if (!body) throw unavailable()
      return body
    },
  }
}

export async function withPublicGit<T>(repository: string, directory: string[], ref: string, pinned: boolean,
  signal: AbortSignal, maxEntries: number, read: (tree: Awaited<ReturnType<typeof snapshot>>) => Promise<T>,
  unchanged?: T & { commit: string }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || repository.split('/').some(x => x === '.' || x === '..')) throw invalid()
  const cwd = await mkdtemp(join(tmpdir(), 'public-market-'))
  try {
    const commit = await fetchCommit(cwd, signal, repository, ref, pinned, unchanged?.commit)
    if (!pinned && unchanged && commit === unchanged.commit) return unchanged
    return await read(await snapshot(command(cwd, signal), commit, directory, maxEntries))
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
