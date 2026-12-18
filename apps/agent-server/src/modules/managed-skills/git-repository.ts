import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { zipSync, type Zippable } from 'fflate'
import {
  idSchema, marketGitCredentialSchema, type MarketGitCredential, marketItemIdSchema, marketItemReferenceSchema,
  marketSkillCodeSchema, marketSourceCodeSchema, repositorySkillMaxEntries,
} from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'
import { normalizeUsername } from '../auth/username.js'
import { gitEnvironment, receivePackAvailable, type GitAuthentication } from './git-auth.js'
import { refreshInstalledCheckout } from './installed-checkout.js'
import { sourceHash } from './skill-source-digest.js'
import { writeExternalTrees, type Folder } from './git-external-trees.js'
import { pathPart } from './git-path-part.js'
import { installedBranch, installedPluginBranch, marketBranch, sharedDraftBranch } from './draft-branch.js'

export type GitSkillFiles = { directories: string[]; files: { path: string; content: string; executable?: boolean }[] }
export type GitSkillSnapshot = GitSkillFiles & { commit: string | null }
export type ExternalSkillChange = { kind?: 'skill' | 'plugin'; skillCode: string; files: GitSkillFiles | null }

export class GitSkillConflict extends Error {
  constructor() { super('技能源文件已更新，请比较版本后再保存。') }
}

export class GitSkillUnavailable extends Error {
  constructor() { super('当前无法访问技能源文件仓库，请重试。') }
}

// Preserve the unavailable contract for existing readers. Publication can
// distinguish explicit authentication failures without retaining Git output.
export class GitSkillCredentialRejected extends GitSkillUnavailable {}

export class GitSkillInvalid extends Error {
  constructor(message = '源文件、目录或提交无效。') { super(message) }
}

type GitOptions = { remote: string; workspaceRoot: string; credential?: MarketGitCredential }
type CommandResult = { status: number; stdout: Buffer; stderr: string }
type Entry = { mode: string; type: string; oid: string; name: string; size?: number }
type SizedBlob = Entry & { size: number }

const maxFileBytes = 1024 * 1024
const maxTotalBytes = 8 * maxFileBytes
const maxEntries = 220
const marker = '.gitkeep'
const oidPattern = /^[a-f0-9]{40}$/
const componentPattern = /^(?:[A-Za-z0-9_-]{1,128}|~[A-Za-z0-9_-]{1,239})$/
const skillIdPattern = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/
const stalePush = /\[(?:rejected|remote rejected)\].*\((?:fetch first|stale info|non-fast-forward|failed to update ref)\)/
const rejectedCredential = /authentication failed|requested URL returned error: (?:401|403)\b|could not read (?:username|password).*terminal prompts disabled/i
const sourceCollections = new Set(['skills', 'plugins'])
const utf8 = new TextDecoder('utf-8', { fatal: true })

function command(args: string[], input?: Buffer | string, auth?: GitAuthentication): Promise<CommandResult> {
  return new Promise((accept, reject) => {
    const child = spawn('git', [
      '-c', 'protocol.allow=never', '-c', 'protocol.file.allow=' + (auth ? 'never' : 'always'), '-c', 'credential.helper=',
      '-c', 'protocol.https.allow=always', '-c', 'http.followRedirects=false', '-c', 'credential.useHttpPath=true',
      '-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args,
    ], {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: '/', env: gitEnvironment(auth),
    })
    const stdout: Buffer[] = []
    let stderr = ''
    let size = 0
    const terminate = () => {
      child.kill('SIGKILL')
      child.stdin.destroy()
      child.stdout.destroy()
      child.stderr.destroy()
      reject(new GitSkillUnavailable())
    }
    const timeout = setTimeout(terminate, 20_000)
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > maxTotalBytes + maxFileBytes) terminate()
      else stdout.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 8192) stderr += chunk.toString('utf8').slice(0, 8192 - stderr.length)
    })
    child.stdin.on('error', () => {})
    child.once('error', () => { clearTimeout(timeout); reject(new GitSkillUnavailable()) })
    child.once('close', status => {
      clearTimeout(timeout)
      if (status === null) reject(new GitSkillUnavailable())
      else accept({ status, stdout: Buffer.concat(stdout), stderr })
    })
    child.stdin.end(input)
  })
}

function remoteAllowed(remote: string) {
  if (remote !== remote.trim() || remote.startsWith('-') || /[\p{Cc}\p{Cf}]/u.test(remote)) return false
  // Only the server supplies local paths for public snapshots. Official sources require HTTPS.
  if (isAbsolute(remote)) return true
  try {
    const url = new URL(remote)
    return /^https:\/\//i.test(remote) && !url.username && !url.password && !url.search && !url.hash
  } catch { return false }
}

function authenticate(remote: string, credential?: MarketGitCredential): GitAuthentication | undefined {
  if (!remoteAllowed(remote)) throw new GitSkillUnavailable()
  if (!credential) return undefined
  const parsed = marketGitCredentialSchema.safeParse(credential)
  if (isAbsolute(remote) || !parsed.success) throw new GitSkillUnavailable()
  return { remote, credential: parsed.data }
}

// A failed network request alone cannot establish that anonymous access is denied.
// Git runs with LC_ALL=C, prompts disabled and no inherited credential helper.
async function requirePrivateRemote(remote: string) {
  const result = await command(['ls-remote', '--', remote, 'HEAD'])
  if (result.status === 0) throw new ServiceError('MARKET_GIT_PUBLIC_REPOSITORY', 409)
  const denied = /terminal prompts disabled|requested URL returned error: (401|403|404)|repository '[^']+' not found/i
  if (result.status !== 128 || !denied.test(result.stderr)) throw new GitSkillUnavailable()
}

export async function probeManagedRemote(remote: string, credential?: MarketGitCredential, check: 'read' | 'write' = 'read'): Promise<void> {
  const auth = authenticate(remote, credential)
  if (check === 'write') {
    if (!auth) throw new GitSkillUnavailable()
    await requirePrivateRemote(remote)
    if (!await receivePackAvailable(auth).catch(() => false)) throw new GitSkillUnavailable()
    return
  }
  const result = await command(['ls-remote', '--', remote, 'HEAD'], undefined, auth)
  if (result.status !== 0) throw new GitSkillUnavailable()
}

function scope(branch: string, target: string) {
  const parts = target.replace(/\/$/, '').split('/')
  const id = parts.pop()
  if (!id || !skillIdPattern.test(id) || !sourceCollections.has(parts[0]!)) throw new GitSkillInvalid()
  if (branch === marketBranch) {
    if (parts.length !== 1) throw new GitSkillInvalid()
  } else if (branch !== sharedDraftBranch || parts.length !== 2 || normalizeUsername(parts[1]!) !== parts[1]) {
    throw new GitSkillInvalid()
  }
  return [...parts, id]
}

function publicationPaths(draftBranch: string, draftPath: string, marketPath: string) {
  const draft = scope(draftBranch, draftPath)
  const market = scope(marketBranch, marketPath)
  if (draftBranch !== sharedDraftBranch || draft[0] !== market[0] || draft[2] !== market[1]) throw new GitSkillInvalid()
  return { draft, market }
}

// Explicit commits must still be reachable on their respective branches. A
// missing subtree yields an empty snapshot with no commit and cannot match.
export async function verifyPublishedTree(git: Pick<ManagedSkillGit, 'read'>, draftBranch: string,
  draftPath: string, draftCommit: string, marketPath: string, marketCommit: string): Promise<GitSkillSnapshot> {
  publicationPaths(draftBranch, draftPath, marketPath)
  if (!oidPattern.test(draftCommit) || !oidPattern.test(marketCommit)) throw new GitSkillInvalid()
  const draft = await git.read(draftBranch, draftPath, draftCommit)
  if (draft.commit !== draftCommit) throw new GitSkillConflict()
  const published = await git.read(marketBranch, marketPath, marketCommit)
  if (published.commit !== marketCommit || sourceHash(draft) !== sourceHash(published)) throw new GitSkillConflict()
  return published
}

function validVersion(version: string) {
  return /^v[1-9][0-9]{0,9}$/.test(version) && Number(version.slice(1)) <= 2147483647
}

function validRepositoryPin(id: string, sha: string) {
  return marketItemReferenceSchema.safeParse(id).success && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)
}

function plainSkillSegment(code: string) {
  return code.length <= 128 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(code)
}

export function safeSkillSegment(code: string): string {
  return plainSkillSegment(code) ? code : '~' + createHash('sha256').update(code).digest('hex')
}

function validSkillSegment(segment: string) {
  return plainSkillSegment(segment) || /^~[a-f0-9]{64}$/.test(segment)
}

function readTarget(branch: string, path: string, commit?: string) {
  if (!branch.startsWith('external/')) return { external: false, target: scope(branch, path).join('/') }
  const [collection, segment, extra] = path.split('/')
  if (!commit || !oidPattern.test(commit) || !marketSourceCodeSchema.safeParse(branch.slice('external/'.length)).success
    || !sourceCollections.has(collection!) || !segment || !validSkillSegment(segment) || extra !== undefined) throw new GitSkillInvalid()
  return { external: true, target: path }
}

function validExternalTask(task: string) {
  const split = task.indexOf('-')
  if (split < 0) return marketItemIdSchema.safeParse(task).success
  return marketItemIdSchema.safeParse(task.slice(0, split)).success && idSchema.safeParse(task.slice(split + 1)).success
}

function externalTask(source: string, task: string, base: string | null) {
  if (!marketSourceCodeSchema.safeParse(source).success || !validExternalTask(task)
    || (base !== null && !oidPattern.test(base))) throw new GitSkillInvalid()
  const branch = 'external/' + source
  const prefix = `Sync ${branch} task `
  return { branch, prefix, message: prefix + task }
}

export function installedSkillPath(username: string, skillKey: string, versionKey: string, source: string, skillCode: string): string {
  const keyValid = skillKey.startsWith('repo_')
    ? marketItemReferenceSchema.safeParse(skillKey.slice(5)).success
    : marketItemIdSchema.safeParse(skillKey).success
  if (!keyValid || !username || normalizeUsername(username) !== username
    || !marketSourceCodeSchema.safeParse(source).success || !validVersion(versionKey)) throw new GitSkillInvalid()
  return `${username}/${source}/${safeSkillSegment(skillCode)}/${versionKey}`
}

export function previousInstalledSkillPath(username: string, skillKey: string, versionKey: string, source: string, skillCode: string): string {
  if (!username || normalizeUsername(username) !== username) throw new GitSkillInvalid()
  const external = skillKey.startsWith('repo_')
  const id = external ? skillKey.slice(5).toLowerCase() : skillKey
  const valid = external
    ? source.startsWith('repo-') && marketSourceCodeSchema.safeParse(source.slice(5)).success && validRepositoryPin(id, versionKey)
    : (source === 'mine' || source === 'official') && marketItemIdSchema.safeParse(id).success && validVersion(versionKey)
  if (!valid) throw new GitSkillInvalid()
  const code = plainSkillSegment(skillCode) ? skillCode : 'skill'
  return `${username}/${source}/${code}--${id}/${external ? 'sha-' : ''}${versionKey}`
}

function previousInstalledPath(owner: string, skillKey: string, versionKey: string): string {
  const external = skillKey.startsWith('repo_')
  const valid = external
    ? validRepositoryPin(skillKey.slice(5), versionKey)
    : skillIdPattern.test(skillKey) && validVersion(versionKey)
  if (!valid) throw new GitSkillInvalid()
  const key = skillKey.toLowerCase()
  return `users/${owner}/${key}/${versionKey}/${key}`
}

export function usernameInstalledSkillPath(username: string, skillKey: string, versionKey: string): string {
  if (!username || normalizeUsername(username) !== username) throw new GitSkillInvalid()
  return previousInstalledPath(username, skillKey, versionKey)
}

export function legacyInstalledSkillPath(userId: string, skillKey: string, versionKey: string): string {
  if (!userId) throw new GitSkillInvalid()
  return previousInstalledPath(pathPart(userId), skillKey, versionKey)
}

// New paths have no persistent item ID. Only historical cleanup paths can supply a key.
export function installedSkillKey(path: string): string | null {
  const parts = path.split('/')
  // Both earlier layouts repeated the key as the final directory.
  if (parts.length === 5 && parts[0] === 'users') {
    const [, owner, key, pin, directory] = parts
    if (!owner || !key || !pin || key !== directory) throw new GitSkillInvalid()
    if (normalizeUsername(owner) !== owner && !componentPattern.test(owner)) throw new GitSkillInvalid()
    if (previousInstalledPath(owner, key, pin) !== path) throw new GitSkillInvalid()
    return key
  }
  const [owner, source, directory, version] = parts
  if (parts.length !== 4 || !owner || !source || !directory || !version) throw new GitSkillInvalid()
  const system = owner === '_system'
  if (validSkillSegment(directory) && validVersion(version) && (system || normalizeUsername(owner) === owner)
    && (marketSourceCodeSchema.safeParse(source).success || (system && marketItemIdSchema.safeParse(source).success))) return null
  const [code, id] = directory.split('--')
  if (!code || !id) throw new GitSkillInvalid()
  const external = source.startsWith('repo-')
  const key = external ? 'repo_' + id : id
  const pin = external ? version.slice(4) : version
  if (previousInstalledSkillPath(owner, key, pin, source, code) !== path) throw new GitSkillInvalid()
  return key
}

function sourceSegments(path: string, allowGitkeep = false) {
  const parts = path.split('/')
  if (path.length > 192 || parts.length > 10 || /[\\:\p{Cc}\p{Cf}]/u.test(path) || Buffer.from(path).toString('utf8') !== path
    || parts.some(part => !part || part !== part.trim() || Buffer.byteLength(part) > 255 || part === '.' || part === '..'
      || /^(?:\.git|git~1)\.*$/i.test(part) || (!allowGitkeep && part.toLowerCase() === marker))) {
    throw new GitSkillInvalid('请填写技能目录内的有效相对路径。')
  }
  return parts
}

function folderAt(folder: Folder, names: string[]) {
  return names.reduce((current, name) => {
    const key = name.normalize('NFC').toLowerCase()
    const existing = current.get(key)
    if (existing) {
      if (!('children' in existing) || existing.name !== name) throw new GitSkillInvalid('源文件中存在冲突的文件或目录路径。')
      return existing.children
    }
    const children: Folder = new Map()
    current.set(key, { name, children })
    return children
  }, folder)
}

function fileTree(input: GitSkillFiles, repositorySnapshot = false) {
  const entryLimit = repositorySnapshot ? repositorySkillMaxEntries : maxEntries
  if (input.files.length + input.directories.length > entryLimit) throw new GitSkillInvalid('技能源文件和目录数量过多。')
  const tree: Folder = new Map()
  let bytes = 0
  for (const path of input.directories) folderAt(tree, sourceSegments(path, repositorySnapshot))
  for (const file of input.files) {
    const parts = sourceSegments(file.path, repositorySnapshot)
    const name = parts.pop()!
    const folder = folderAt(tree, parts)
    const key = name.normalize('NFC').toLowerCase()
    if (folder.has(key)) throw new GitSkillInvalid('源文件中存在冲突的文件或目录路径。')
    if (file.content.length > Math.ceil(maxFileBytes / 3) * 4) throw new GitSkillInvalid('单个源文件最多 1 MB。')
    const content = Buffer.from(file.content, 'base64')
    bytes += content.length
    if (content.toString('base64') !== file.content) throw new GitSkillInvalid('源文件编码无效。')
    if (content.length > maxFileBytes || bytes > maxTotalBytes) throw new GitSkillInvalid('源文件总大小最多 8 MB，单个文件最多 1 MB。')
    folder.set(key, { name, content, executable: file.executable })
  }
  if (entryCount(tree) > entryLimit) throw new GitSkillInvalid('技能源文件和目录数量过多。')
  return tree
}

function entryCount(folder: Folder): number {
  return [...folder.values()].reduce((count, entry) => count + 1 + ('children' in entry ? entryCount(entry.children) : 0), 0)
}

function entries(output: Buffer): Entry[] {
  let text: string
  try { text = utf8.decode(output) } catch { throw new GitSkillInvalid('仓库中包含无法读取的文件名。') }
  return text.split('\0').filter(Boolean).map(row => {
    const split = row.indexOf('\t')
    const [mode, type, oid, size] = row.slice(0, split).split(/ +/)
    if (split < 0 || !mode || !type || !oid || !oidPattern.test(oid)) throw new GitSkillUnavailable()
    return { mode, type, oid, size: size && size !== '-' ? Number(size) : undefined, name: row.slice(split + 1) }
  })
}

function treeEntry(name: string, oid: string): Entry {
  return { mode: '040000', type: 'tree', oid, name }
}

function emptySnapshot(): GitSkillSnapshot { return { commit: null, directories: [], files: [] } }

const pendingWrites = new Map<string, Promise<void>>()

export class ManagedSkillGit {
  readonly remote: string
  private readonly workspaceRoot: string

  readonly #auth: GitAuthentication | undefined

  constructor({ remote, workspaceRoot, credential }: GitOptions, private readonly prepare?: () => Promise<void>) {
    this.#auth = authenticate(remote, credential)
    if (!isAbsolute(remote) && !this.#auth) throw new GitSkillUnavailable()
    this.remote = remote
    this.workspaceRoot = resolve(workspaceRoot)
  }

  private async run<T>(operation: (git: GitOperation) => Promise<T>): Promise<T> {
    let temporary: string | undefined
    try {
      await this.prepare?.()
      // Only the installed-branch checkout may initialize the persistent root.
      temporary = await mkdtemp(join(tmpdir(), 'agent-git-'))
      const init = await command(['init', '--template=', '--object-format=sha1', '--quiet', temporary])
      if (init.status !== 0) throw new GitSkillUnavailable()
      // Reuse local objects without copying all historical versions on every preview or installation.
      if (isAbsolute(this.remote) && !/[\r\n]/.test(this.remote)) {
        await writeFile(join(temporary, '.git/objects/info/alternates'), join(this.remote, 'objects') + '\n')
      }
      return await operation(new GitOperation(this.remote, temporary, this.#auth))
    } catch (error) {
      if (error instanceof GitSkillInvalid || error instanceof GitSkillConflict || error instanceof ServiceError ||
          error instanceof GitSkillCredentialRejected) throw error
      throw new GitSkillUnavailable()
    } finally {
      if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => { throw new GitSkillUnavailable() })
    }
  }

  async refreshInstalledCheckout(kind: 'skill' | 'plugin', signal?: AbortSignal) {
    if (!this.#auth) throw new GitSkillUnavailable()
    try { await refreshInstalledCheckout(this.workspaceRoot, kind, this.#auth, signal) }
    catch { throw new GitSkillUnavailable() }
  }

  read(...args: Parameters<GitOperation['read']>) { return this.run(git => git.read(...args)) }
  archive(...args: Parameters<GitOperation['archive']>) { return this.run(git => git.archive(...args)) }
  write(...args: Parameters<GitOperation['write']>) { return this.run(git => git.write(...args)) }
  removeDraft(...args: Parameters<GitOperation['removeDraft']>) { return this.run(git => git.removeDraft(...args)) }
  publish(...args: Parameters<GitOperation['publish']>) { return this.run(git => git.publish(...args)) }

  syncExternal(...args: Parameters<GitOperation['syncExternal']>) {
    return this.run(git => git.syncExternal(...args))
  }

  verifyExternalBase(sourceCode: string, commit: string) {
    return this.run(git => git.verifyExternalBase(sourceCode, commit))
  }

  externalReceipt(...args: Parameters<GitOperation['externalReceipt']>) {
    return this.run(git => git.externalReceipt(...args))
  }

  ensureInstalled(...args: Parameters<GitOperation['ensureInstalled']>) {
    return this.run(git => git.ensureInstalled(...args))
  }

  removeInstalled(...args: Parameters<GitOperation['removeInstalled']>) {
    return this.run(git => git.removeInstalled(...args))
  }
}

class GitOperation {
  constructor(private readonly remote: string, private readonly repository: string, private readonly auth?: GitAuthentication) {}

  private async git(args: string[], input?: Buffer | string) {
    const network = args[0] === 'fetch' || args[0] === 'push'
    const result = await command(['-C', this.repository, ...args], input, network ? this.auth : undefined)
    if (network && this.auth && result.status !== 0 && rejectedCredential.test(result.stderr)) {
      throw new GitSkillCredentialRejected()
    }
    return result
  }

  private async checked(args: string[], input?: Buffer | string) {
    const result = await this.git(args, input)
    if (result.status !== 0) throw new GitSkillUnavailable()
    return result.stdout
  }

  private async fetchHead<T>(branch: string, action: (head: string | null) => Promise<T>) {
    const remoteRef = `refs/heads/${branch}`
    const fetchRef = `refs/remotes/origin/${branch}`
    const result = await this.git(['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', this.remote, `+${remoteRef}:${fetchRef}`])
    if (result.status !== 0) {
      if (result.stderr.includes(`couldn't find remote ref ${remoteRef}`)) return action(null)
      throw new GitSkillUnavailable()
    }
    const head = (await this.checked(['rev-parse', '--verify', fetchRef])).toString('utf8').trim()
    if (!oidPattern.test(head)) throw new GitSkillUnavailable()
    return action(head)
  }

  private async treeAt(commit: string | null, path: string) {
    if (!commit) return null
    const [entry] = entries(await this.checked(['--literal-pathspecs', 'ls-tree', '-z', commit, '--', path]))
    if (entry && (entry.type !== 'tree' || entry.name !== path)) throw new GitSkillInvalid('技能目标路径已被其他文件占用。')
    return entry?.oid ?? null
  }

  private async includes(head: string | null, commit: string) {
    if (!head || !oidPattern.test(commit)) return false
    if (head === commit) return true
    return (await this.git(['merge-base', '--is-ancestor', commit, head])).status === 0
  }

  private async lastChanged(head: string, target: string) {
    const revision = (await this.checked(['--literal-pathspecs', 'rev-list', '-1', head, '--', target])).toString('utf8').trim()
    if (!oidPattern.test(revision)) throw new GitSkillUnavailable()
    return revision
  }

  private async treeContents(tree: string, external = false) {
    const listed = entries(await this.checked(['ls-tree', '-r', '-t', '-l', '-z', tree]))
    const limit = external ? repositorySkillMaxEntries : maxEntries
    // An empty directory may contribute both a tree and a hidden placeholder.
    if (listed.length > 2 * limit + 1) throw new GitSkillInvalid('技能源文件和目录数量过多。')
    const directories: string[] = []
    const blobs: SizedBlob[] = []
    const shape: Folder = new Map()
    let bytes = 0
    for (const entry of listed) {
      if (entry.type === 'tree') {
        folderAt(shape, sourceSegments(entry.name, external))
        directories.push(entry.name)
        continue
      }
      if (entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode) || entry.size === undefined
        || !Number.isSafeInteger(entry.size) || entry.size < 0) throw new GitSkillInvalid('技能目录包含不支持的文件。')
      const placeholder = !external && entry.name.split('/').at(-1) === marker && entry.size === 0
      if (placeholder) {
        const parent = entry.name.split('/').slice(0, -1).join('/')
        if (parent) sourceSegments(parent)
        continue
      }
      const parts = sourceSegments(entry.name, external)
      const name = parts.pop()!
      const parent = folderAt(shape, parts)
      const key = name.normalize('NFC').toLowerCase()
      if (parent.has(key)) throw new GitSkillInvalid('源文件中存在冲突的文件或目录路径。')
      parent.set(key, { name, content: Buffer.alloc(0) })
      bytes += entry.size
      if (entry.size > maxFileBytes || bytes > maxTotalBytes) throw new GitSkillInvalid('源文件大小超出限制。')
      blobs.push({ ...entry, size: entry.size })
    }

    if (entryCount(shape) > limit) throw new GitSkillInvalid('技能源文件和目录数量过多。')
    const input = blobs.map(entry => entry.oid + '\n').join('')
    const batch = input ? await this.checked(['cat-file', '--batch'], input) : Buffer.alloc(0)
    let offset = 0
    const files = blobs.map(entry => {
      const header = Buffer.from(`${entry.oid} blob ${entry.size}\n`)
      const start = offset + header.length
      const end = start + entry.size
      if (!batch.subarray(offset, start).equals(header) || batch[end] !== 10) throw new GitSkillUnavailable()
      offset = end + 1
      return { path: entry.name, mode: entry.mode, content: batch.subarray(start, end) }
    })
    if (offset !== batch.length) throw new GitSkillUnavailable()
    return { directories, files }
  }

  private async readFiles(tree: string, commit: string, external = false): Promise<GitSkillSnapshot> {
    const { directories, files: blobs } = await this.treeContents(tree, external)
    const files = blobs.map(blob => ({
      path: blob.path, content: blob.content.toString('base64'), ...(blob.mode === '100755' ? { executable: true } : {}),
    }))
    return { commit, directories: directories.sort(), files: files.sort((a, b) => a.path < b.path ? -1 : a.path === b.path ? 0 : 1) }
  }

  async archive(branch: string, path: string, commit: string): Promise<Buffer> {
    const { external, target } = readTarget(branch, path, commit)
    return this.fetchHead(branch, async head => {
      if (!await this.includes(head, commit)) throw new GitSkillInvalid('找不到该分支的技能源文件版本。')
      const tree = await this.treeAt(commit, target)
      if (!tree) throw new GitSkillInvalid('技能版本没有源文件。')
      const { directories, files } = await this.treeContents(tree, external)
      const prefix = target.split('/').at(-1)! + '/'
      const entries: Zippable = Object.create(null)
      for (const file of files) entries[prefix + file.path] = [file.content, { os: 3, attrs: parseInt(file.mode, 8) << 16 }]
      const parents = new Set([...directories, ...files.map(file => file.path)].map(name => name.split('/').slice(0, -1).join('/')))
      for (const directory of directories.filter(name => !parents.has(name))) {
        entries[prefix + directory + '/'] = [new Uint8Array(), { os: 3, attrs: (0o040755 << 16) | 0x10 }]
      }
      // Export raw objects so a skill's .gitattributes cannot rewrite or omit approved content.
      return Buffer.from(zipSync(entries, { level: 0, mtime: new Date(2000, 0, 1) }))
    })
  }

  async read(branch: string, path: string, commit?: string): Promise<GitSkillSnapshot> {
    const { external, target } = readTarget(branch, path, commit)
    return this.fetchHead(branch, async head => {
      if (commit && !await this.includes(head, commit)) throw new GitSkillInvalid('找不到该分支的技能源文件版本。')
      const revision = commit ?? head
      const tree = await this.treeAt(revision, target)
      if (external && !tree && await this.treeAt(revision, target.startsWith('plugins/') ? 'skills' : 'plugins')) {
        throw new GitSkillInvalid('外部来源类型不匹配。')
      }
      return tree && revision ? this.readFiles(tree, commit ?? await this.lastChanged(revision, target), external) : emptySnapshot()
    })
  }

  private async makeTree(nodes: Entry[]) {
    const input = nodes.map(entry => `${entry.mode} ${entry.type} ${entry.oid}\t${entry.name}\0`).join('')
    return (await this.checked(['mktree', '-z'], input)).toString('utf8').trim()
  }

  private async writeFolder(folder: Folder, executables: Set<string>, prefix = '') {
    const nodes: Entry[] = []
    const writeBlob = async (name: string, content: Buffer, executable: boolean) => {
      const oid = (await this.checked(['hash-object', '-w', '--stdin'], content)).toString('utf8').trim()
      nodes.push({ mode: executable ? '100755' : '100644', type: 'blob', oid, name })
    }
    for (const node of folder.values()) {
      const path = prefix + node.name
      if ('children' in node) nodes.push(treeEntry(node.name, await this.writeFolder(node.children, executables, path + '/')))
      else await writeBlob(node.name, node.content, node.executable ?? executables.has(path))
    }
    if (prefix && !nodes.length) await writeBlob(marker, Buffer.alloc(0), false)
    return this.makeTree(nodes)
  }

  private async putTree(root: string | null, parts: string[], tree: string | null): Promise<string> {
    const parents: { name: string; siblings: Entry[] }[] = []
    let current = root
    for (const name of parts) {
      const children = current ? entries(await this.checked(['ls-tree', '-z', current])) : []
      const child = children.find(entry => entry.name === name)
      if (child && child.type !== 'tree') throw new GitSkillInvalid('技能目标路径已被其他文件占用。')
      parents.push({ name, siblings: children.filter(entry => entry !== child) })
      current = child?.oid ?? null
    }
    // Rebuild ancestors bottom up. Removing the last child prunes an empty directory.
    let replacement = tree
    for (const { name, siblings } of parents.reverse()) {
      const children = replacement ? [...siblings, treeEntry(name, replacement)] : siblings
      replacement = children.length ? await this.makeTree(children) : null
    }
    return replacement ?? this.makeTree([])
  }

  private versionFolder(files: GitSkillFiles, repositoryFiles: boolean, kind: 'skill' | 'plugin') {
    const folder = fileTree(files, repositoryFiles)
    if (kind === 'plugin') {
      const manifest = folder.get('.codex-plugin')
      const entry = manifest && 'children' in manifest && manifest.name === '.codex-plugin' && manifest.children.get('plugin.json')
      if (!entry || entry.name !== 'plugin.json' || !('content' in entry)) throw new GitSkillInvalid('插件缺少清单。')
    } else {
      const entry = folder.get('skill.md')
      if (!entry || entry.name !== 'SKILL.md' || !('content' in entry)) throw new GitSkillInvalid('技能版本缺少 SKILL.md。')
    }
    return folder
  }

  private versionTree(files: GitSkillFiles, repositoryFiles: boolean, kind: 'skill' | 'plugin') {
    return this.writeFolder(this.versionFolder(files, repositoryFiles, kind), new Set())
  }

  private async externalRoot(base: string | null, changes: ExternalSkillChange[]) {
    const kind = changes[0]?.kind ?? 'skill'
    if (changes.some(change => (change.kind ?? 'skill') !== kind)) throw new GitSkillInvalid()
    const collection = kind === 'plugin' ? 'plugins' : 'skills'
    const previousTree = await this.treeAt(base, collection)
    if (!previousTree && await this.treeAt(base, collection === 'skills' ? 'plugins' : 'skills')) throw new GitSkillConflict()
    const existing = previousTree ? entries(await this.checked(['ls-tree', '-z', previousTree])) : []
    const paths = new Map(existing.map(entry => [entry.name, entry]))
    const seen = new Set<string>()
    const folders = new Map<string, Folder>()
    for (const { skillCode, files } of changes) {
      if (!marketSkillCodeSchema.safeParse(skillCode).success) throw new GitSkillInvalid()
      const name = safeSkillSegment(skillCode)
      if (seen.has(name)) throw new GitSkillInvalid()
      seen.add(name)
      const previous = paths.get(name)
      if (previous && previous.type !== 'tree') throw new GitSkillConflict()
      if (files === null) paths.delete(name)
      else folders.set(name, this.versionFolder(files, true, kind))
    }
    const trees = await writeExternalTrees(this.checked.bind(this), folders)
    for (const [name, oid] of trees) paths.set(name, treeEntry(name, oid))
    const next = paths.size ? await this.makeTree([...paths.values()]) : null
    return next === previousTree ? null : this.putTree(base, [collection], next)
  }

  private async externalHead(head: string) {
    const info = await this.checked(['show', '--no-patch', '--format=format:%T%x00%P%x00%B', head])
    const [tree, parents, subject] = info.toString('utf8').replace(/\n$/, '').split('\0')
    return { tree, parents, subject }
  }

  async verifyExternalBase(sourceCode: string, commit: string) {
    if (!marketSourceCodeSchema.safeParse(sourceCode).success) throw new GitSkillInvalid()
    return this.fetchHead('external/' + sourceCode, async head => {
      if (!await this.includes(head, commit)) throw new ServiceError('MARKET_HISTORY_UNAVAILABLE', 503)
    })
  }

  async externalReceipt(sourceCode: string, taskId: string, baseCommit: string | null): Promise<string | null> {
    const { branch, message } = externalTask(sourceCode, taskId, baseCommit)
    return this.fetchHead(branch, async head => {
      if (!head) return null
      const { parents, subject } = await this.externalHead(head)
      return subject === message && parents === (baseCommit ?? '') ? head : null
    })
  }

  async syncExternal(sourceCode: string, taskId: string, baseCommit: string | null, changes: ExternalSkillChange[]): Promise<string | null> {
    const { branch, prefix, message } = externalTask(sourceCode, taskId, baseCommit)
    const result = await this.changeBranch(branch, async head => {
      if (!head && baseCommit) throw new GitSkillConflict()
      if (head) {
        const { tree, parents, subject } = await this.externalHead(head)
        if (!subject?.startsWith(prefix) || !validExternalTask(subject.slice(prefix.length))) {
          throw new GitSkillConflict()
        }
        // Recover a successful push whose database transaction never completed. Task IDs
        // alone are not unique across databases, so also reproduce the entire result tree.
        if (head !== baseCommit) {
          if (subject !== message || parents !== (baseCommit ?? '') || tree !== await this.externalRoot(baseCommit, changes)) {
            throw new GitSkillConflict()
          }
          return { commit: head }
        }
      }
      const root = await this.externalRoot(baseCommit, changes)
      if (!root) return { commit: baseCommit }
      const commit = await this.pushCommit(branch, head, root, message)
      return commit ? { commit } : null
    })
    return result.commit
  }

  async ensureInstalled(path: string, files: GitSkillFiles, kind: 'skill' | 'plugin' = 'skill',
    beforePush?: (tree?: string) => Promise<void>, mode: 'immutable' | 'reclaim-system' = 'immutable'): Promise<void> {
    const key = installedSkillKey(path)
    const reclaim = mode === 'reclaim-system'
    if (reclaim && (!beforePush || !/^_system\/[a-z]/.test(path))) throw new GitSkillInvalid()
    const proposed = await this.versionTree(files, key === null || key.startsWith('repo_'), kind)
    const branch = kind === 'plugin' ? installedPluginBranch : installedBranch
    await this.changeBranch(branch, async head => {
      const current = await this.treeAt(head, path)
      // Reclaim advances the branch lease even for identical bytes, fencing stale pushes.
      if (!reclaim && current === proposed) return true
      if (!reclaim && current) throw new GitSkillConflict()
      const root = await this.putTree(head, path.split('/'), proposed)
      return await this.pushCommit(branch, head, root, `Install ${path}`, beforePush && (() => beforePush(proposed))) ? true : null
    })
  }

  async removeInstalled(path: string, expected?: GitSkillFiles, kind: 'skill' | 'plugin' = 'skill',
    beforePush?: () => Promise<void>, recordedTree?: string): Promise<void> {
    const key = installedSkillKey(path)
    if (recordedTree !== undefined && (!oidPattern.test(recordedTree) || !path.startsWith('_system/') || !beforePush)) {
      throw new GitSkillInvalid()
    }
    const expectedTree = expected === undefined ? recordedTree : await this.versionTree(expected, key === null || key.startsWith('repo_'), kind)
    const branch = kind === 'plugin' ? installedPluginBranch : installedBranch
    await this.changeBranch(branch, async head => {
      const current = await this.treeAt(head, path)
      if (!current || (expectedTree !== undefined && current !== expectedTree)) return true
      const root = await this.putTree(head, path.split('/'), null)
      return await this.pushCommit(branch, head, root, `Remove ${path}`, beforePush) ? true : null
    })
  }

  async removeDraft(branch: string, path: string, expectedCommit: string, kind: 'skill' | 'plugin' = 'skill'): Promise<void> {
    const parts = scope(branch, path)
    if (branch !== sharedDraftBranch || parts[0] !== kind + 's' || path !== parts.join('/') || !oidPattern.test(expectedCommit)) {
      throw new GitSkillInvalid()
    }
    await this.changeBranch(branch, async head => {
      if (!head || !await this.treeAt(head, path)) return true
      // A recreated draft can have an identical tree but must survive a stale deletion.
      if (await this.lastChanged(head, path) !== expectedCommit) throw new GitSkillConflict()
      const root = await this.putTree(head, parts, null)
      return await this.pushCommit(branch, head, root, `Remove ${kind} draft ${parts[2]}`) ? true : null
    })
  }

  async write(branch: string, path: string, baseCommit: string | null, next: GitSkillFiles, message: string): Promise<GitSkillSnapshot> {
    const parts = scope(branch, path)
    const folder = fileTree(next)
    if (branch === marketBranch || (baseCommit && !oidPattern.test(baseCommit))) throw new GitSkillInvalid()
    return this.writeTree(branch, parts, baseCommit, message, async base => {
      const previous = base ? entries(await this.checked(['ls-tree', '-r', '-z', base])) : []
      const executables = new Set(previous.filter(entry => entry.mode === '100755').map(entry => entry.name))
      return this.writeFolder(folder, executables)
    })
  }

  async publish(draftBranch: string, draftPath: string, draftCommit: string, marketPath: string, baseCommit: string | null,
    message: string, beforePush?: () => Promise<void>): Promise<GitSkillSnapshot> {
    const { draft, market } = publicationPaths(draftBranch, draftPath, marketPath)
    if (baseCommit !== null && !oidPattern.test(baseCommit)) throw new GitSkillInvalid()
    return this.fetchHead(draftBranch, async head => {
      if (!await this.includes(head, draftCommit)) throw new GitSkillInvalid('找不到该分支的技能源文件版本。')
      const tree = await this.treeAt(draftCommit, draft.join('/'))
      if (!tree) throw new GitSkillInvalid('技能版本没有源文件。')
      await this.readFiles(tree, draftCommit)
      return this.writeTree(marketBranch, market, baseCommit, message, async () => tree, beforePush)
    })
  }

  private async changeBranch<T>(branch: string, change: (head: string | null) => Promise<T | null>): Promise<T> {
    const key = this.remote + '\0' + branch
    const previous = pendingWrites.get(key) ?? Promise.resolve()
    const work = previous.then(async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        const result = await this.fetchHead(branch, change)
        if (result !== null) return result
      }
      throw new GitSkillConflict()
    })
    const tail = work.then(() => undefined, () => undefined)
    pendingWrites.set(key, tail)
    try { return await work } finally {
      if (pendingWrites.get(key) === tail) pendingWrites.delete(key)
    }
  }

  private async pushCommit(branch: string, head: string | null, root: string, message: string,
    beforePush?: () => Promise<void>) {
    const parents = head ? ['-p', head] : []
    const commit = (await this.checked(['commit-tree', root, ...parents, '-F', '-'], message)).toString('utf8').trim()
    const ref = `refs/heads/${branch}`
    if (this.auth) await requirePrivateRemote(this.remote)
    await beforePush?.()
    const result = await this.git(['push', '--porcelain', '--recurse-submodules=no',
      `--force-with-lease=${ref}:${head ?? ''}`, this.remote, `${commit}:${ref}`])
    if (result.status === 0) return commit
    if (stalePush.test(result.stdout.toString())) return null
    throw new GitSkillUnavailable()
  }

  private async writeTree(branch: string, parts: string[], baseCommit: string | null, message: string,
    prepare: (base: string | null) => Promise<string>, beforePush?: () => Promise<void>) {
    let prepared: string | undefined
    const target = parts.join('/')
    return this.changeBranch(branch, async head => {
      if (baseCommit && !await this.includes(head, baseCommit)) throw new GitSkillConflict()
      const current = await this.treeAt(head, target)
      const base = await this.treeAt(baseCommit, target)
      const proposed = prepared ??= await prepare(base)
      if (current === proposed && head) return this.readFiles(current, await this.lastChanged(head, target))
      if (current !== base) throw new GitSkillConflict()

      const root = await this.putTree(head, parts, proposed)
      const commit = await this.pushCommit(branch, head, root, message, beforePush)
      return commit ? this.readFiles(proposed, commit) : null
    })
  }
}
