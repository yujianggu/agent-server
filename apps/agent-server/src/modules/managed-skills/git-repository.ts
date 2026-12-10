import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { zipSync, type Zippable } from 'fflate'
import { marketItemReferenceSchema, repositorySkillMaxEntries } from '@agent-server/protocol'
import { pathPart } from './git-path-part.js'
import { sharedDraftBranch } from './draft-branch.js'

export type GitSkillFiles = { directories: string[]; files: { path: string; content: string; executable?: boolean }[] }
export type GitSkillSnapshot = GitSkillFiles & { commit: string | null }

export class GitSkillConflict extends Error {
  constructor() { super('技能源文件已更新，请比较版本后再保存。') }
}

export class GitSkillUnavailable extends Error {
  constructor() { super('当前无法访问技能源文件仓库，请重试。') }
}

export class GitSkillInvalid extends Error {
  constructor(message = '源文件、目录或提交无效。') { super(message) }
}

type GitOptions = { remote: string; cacheDirectory: string; consolidateDrafts?: boolean }
type CommandResult = { status: number; stdout: Buffer; stderr: string }
type Entry = { mode: string; type: string; oid: string; name: string; size?: number }
type Folder = Map<string, SourceNode>
type SourceNode = { name: string; children: Folder } | { name: string; content: Buffer; executable?: boolean }
type SizedBlob = Entry & { size: number }

const maxFileBytes = 1024 * 1024
const maxTotalBytes = 8 * maxFileBytes
const maxEntries = 220
const marker = '.gitkeep'
const moveSubject = 'Move skill drafts to username directory'
const oidPattern = /^[a-f0-9]{40}$/
const componentPattern = /^(?:[A-Za-z0-9_-]{1,128}|~[A-Za-z0-9_-]{1,239})$/
const skillIdPattern = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/
const legacyDraftRef = /^refs\/heads\/(draft\/(0[2-9]|[1-9][0-9]{1,3}))$/
const stalePush = /\[(?:rejected|remote rejected)\].*\((?:fetch first|stale info|non-fast-forward|failed to update ref)\)/
const sourceCollections = new Set(['skills', 'plugins'])
const utf8 = new TextDecoder('utf-8', { fatal: true })

function command(args: string[], input?: Buffer | string): Promise<CommandResult> {
  return new Promise((accept, reject) => {
    const env = { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1',
      GIT_AUTHOR_NAME: 'AI Coding Skills', GIT_AUTHOR_EMAIL: 'skills@agent-server.invalid',
      GIT_COMMITTER_NAME: 'AI Coding Skills', GIT_COMMITTER_EMAIL: 'skills@agent-server.invalid' }
    for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
      delete (env as NodeJS.ProcessEnv)[key]
    }
    const child = spawn('git', [
      '-c', 'protocol.allow=never', '-c', 'protocol.file.allow=always',
      '-c', 'protocol.ssh.allow=always', '-c', 'protocol.https.allow=always',
      '-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args,
    ], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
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
  if (isAbsolute(remote) || /^[a-z0-9_-]+@[a-z0-9.-]+:[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)+$/i.test(remote)) return true
  try {
    const url = new URL(remote)
    return ['https:', 'ssh:', 'file:'].includes(url.protocol) && !url.password
      && (url.protocol !== 'https:' || !url.username) && !url.search && !url.hash
  } catch { return false }
}

function draftSpaceParts(branch: string, path: string) {
  const parts = path.replace(/\/$/, '').split('/')
  const user = parts[2]
  if (!/^draft\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(branch) || parts.length !== 3
    || !sourceCollections.has(parts[0]!) || !componentPattern.test(parts[1]!) || !user || Buffer.byteLength(user) > 255
    || user === '.' || user === '..' || /^(?:\.git|git~1)[. ]*$/i.test(user)
    || /[\\:\p{Cc}\p{Cf}]/u.test(user) || Buffer.from(user).toString('utf8') !== user) throw new GitSkillInvalid()
  return parts
}

function scope(branch: string, target: string) {
  const parts = target.replace(/\/$/, '').split('/')
  const id = parts.pop()
  if (!id || !skillIdPattern.test(id)) throw new GitSkillInvalid()
  if (branch === 'market') {
    if (parts.length !== 2 || !sourceCollections.has(parts[0]!) || !componentPattern.test(parts[1]!)) throw new GitSkillInvalid()
  } else {
    if (parts.length !== 3) throw new GitSkillInvalid()
    draftSpaceParts(branch, parts.join('/'))
  }
  return [...parts, id]
}

function installedSegments(path: string) {
  const parts = path.split('/')
  const [root, workspace, collection, user, key, version, directory] = parts
  if (parts.length !== 7 || root !== 'workspaces' || collection !== 'users'
    || !workspace || !componentPattern.test(workspace) || !user || !componentPattern.test(user)
    || !key || key !== directory || !version) throw new GitSkillInvalid()
  const valid = key.startsWith('repo_')
    ? key === key.toLowerCase() && marketItemReferenceSchema.safeParse(key.slice(5)).success && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(version)
    : skillIdPattern.test(key) && /^v[1-9][0-9]{0,9}$/.test(version) && Number(version.slice(1)) <= 2147483647
  if (!valid) throw new GitSkillInvalid()
  return parts
}

export function installedSkillPath(workspaceId: string, userId: string, skillKey: string, versionKey: string): string {
  if (!workspaceId || !userId) throw new GitSkillInvalid()
  const key = skillKey.startsWith('repo_') ? skillKey.toLowerCase() : skillKey
  const path = `workspaces/${pathPart(workspaceId)}/users/${pathPart(userId)}/${key}/${versionKey}/${key}`
  return installedSegments(path).join('/')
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

export function managedGitCacheName(remote: string) {
  return createHash('sha256').update(remote).digest('hex') + '.git'
}

export class ManagedSkillGit {
  private readonly repository: string
  private readonly remote: string
  private readonly consolidateDrafts: boolean
  private readonly pendingWrites = new Map<string, Promise<void>>()
  private ready?: Promise<void>
  private draftReady?: Promise<void>

  constructor({ remote, cacheDirectory, consolidateDrafts = false }: GitOptions) {
    if (!remoteAllowed(remote)) throw new GitSkillUnavailable()
    this.remote = remote
    this.consolidateDrafts = consolidateDrafts
    this.repository = resolve(cacheDirectory, managedGitCacheName(remote))
  }

  private async initialize() {
    const headPath = join(this.repository, 'HEAD')
    try {
      await access(headPath)
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new GitSkillUnavailable()
    }
    let temporary: string | undefined
    try {
      await mkdir(dirname(this.repository), { recursive: true, mode: 0o700 })
      temporary = await mkdtemp(this.repository + '.init-')
      const result = await command(['init', '--bare', '--template=', '--object-format=sha1', '--quiet', temporary])
      if (result.status !== 0) throw new GitSkillUnavailable()
      try { await rename(temporary, this.repository) } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        await access(headPath)
      }
    } catch { throw new GitSkillUnavailable() }
    finally { if (temporary) await rm(temporary, { recursive: true, force: true }) }
  }

  private async git(args: string[], input?: Buffer | string) {
    this.ready ??= this.initialize().catch(error => { this.ready = undefined; throw error })
    await this.ready
    return command([`--git-dir=${this.repository}`, ...args], input)
  }

  private async checked(args: string[], input?: Buffer | string) {
    const result = await this.git(args, input)
    if (result.status !== 0) throw new GitSkillUnavailable()
    return result.stdout
  }

  prepareSharedDraft() {
    this.draftReady ??= this.consolidateDraftBranches().catch(error => {
      this.draftReady = undefined
      throw error
    })
    return this.draftReady
  }

  private async withHead<T>(branch: string, action: (head: string | null) => Promise<T>) {
    if (this.consolidateDrafts && branch === sharedDraftBranch) await this.prepareSharedDraft()
    return this.fetchHead(branch, action)
  }

  private async fetchHead<T>(branch: string, action: (head: string | null) => Promise<T>) {
    const remoteRef = `refs/heads/${branch}`
    const fetchRef = `refs/managed-skill-cache/${randomUUID()}`
    const result = await this.git(['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', this.remote, `+${remoteRef}:${fetchRef}`])
    if (result.status !== 0) {
      if (result.stderr.includes(`couldn't find remote ref ${remoteRef}`)) return action(null)
      throw new GitSkillUnavailable()
    }
    try {
      const head = (await this.checked(['rev-parse', '--verify', fetchRef])).toString('utf8').trim()
      if (!oidPattern.test(head)) throw new GitSkillUnavailable()
      // Advertise the last fetch during negotiation, including on other server instances sharing this cache.
      await this.checked(['update-ref', `refs/managed-skill-branches/${branch}`, head])
      return await action(head)
    } finally {
      await this.git(['update-ref', '-d', fetchRef]).catch(() => undefined)
    }
  }

  private async treeAt(commit: string | null, path: string) {
    if (!commit) return null
    const [entry] = entries(await this.checked(['--literal-pathspecs', 'ls-tree', '-z', commit, '--', path]))
    if (entry && (entry.type !== 'tree' || entry.name !== path)) throw new GitSkillInvalid('技能目标路径已被其他文件占用。')
    return entry?.oid ?? null
  }

  private async snapshotTree(branch: string, parts: string[], revision: string | null, legacyDraftPath?: string) {
    const target = parts.join('/')
    const current = await this.treeAt(revision, target)
    if (current || !legacyDraftPath || legacyDraftPath === target) return current
    const legacy = scope(branch, legacyDraftPath)
    if (branch === 'market' || legacy[0] !== parts[0] || legacy[1] !== parts[1] || legacy[3] !== parts[3]) throw new GitSkillInvalid()
    return this.treeAt(revision, legacy.join('/'))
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

  private async treeContents(tree: string) {
    const listed = entries(await this.checked(['ls-tree', '-r', '-t', '-l', '-z', tree]))
    // An empty directory may contribute both a tree and a hidden placeholder.
    if (listed.length > 2 * maxEntries + 1) throw new GitSkillInvalid('技能源文件和目录数量过多。')
    const directories: string[] = []
    const blobs: SizedBlob[] = []
    const shape: Folder = new Map()
    let bytes = 0
    for (const entry of listed) {
      if (entry.type === 'tree') {
        folderAt(shape, sourceSegments(entry.name))
        directories.push(entry.name)
        continue
      }
      if (entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode) || entry.size === undefined
        || !Number.isSafeInteger(entry.size) || entry.size < 0) throw new GitSkillInvalid('技能目录包含不支持的文件。')
      const placeholder = entry.name.split('/').at(-1) === marker && entry.size === 0
      if (placeholder) {
        const parent = entry.name.split('/').slice(0, -1).join('/')
        if (parent) sourceSegments(parent)
        continue
      }
      const parts = sourceSegments(entry.name)
      const name = parts.pop()!
      const parent = folderAt(shape, parts)
      const key = name.normalize('NFC').toLowerCase()
      if (parent.has(key)) throw new GitSkillInvalid('源文件中存在冲突的文件或目录路径。')
      parent.set(key, { name, content: Buffer.alloc(0) })
      bytes += entry.size
      if (entry.size > maxFileBytes || bytes > maxTotalBytes) throw new GitSkillInvalid('源文件大小超出限制。')
      blobs.push({ ...entry, size: entry.size })
    }

    if (entryCount(shape) > maxEntries) throw new GitSkillInvalid('技能源文件和目录数量过多。')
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

  private async readFiles(tree: string, commit: string): Promise<GitSkillSnapshot> {
    const { directories, files: blobs } = await this.treeContents(tree)
    const files = blobs.map(blob => ({
      path: blob.path, content: blob.content.toString('base64'), ...(blob.mode === '100755' ? { executable: true } : {}),
    }))
    return { commit, directories: directories.sort(), files: files.sort((a, b) => a.path < b.path ? -1 : a.path === b.path ? 0 : 1) }
  }

  async archive(branch: string, path: string, commit: string, legacyDraftPath?: string): Promise<Buffer> {
    const parts = scope(branch, path)
    return this.withHead(branch, async head => {
      if (!await this.includes(head, commit)) throw new GitSkillInvalid('找不到该分支的技能源文件版本。')
      const tree = await this.snapshotTree(branch, parts, commit, legacyDraftPath)
      if (!tree) throw new GitSkillInvalid('技能版本没有源文件。')
      const { directories, files } = await this.treeContents(tree)
      const prefix = parts.at(-1)! + '/'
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

  async read(branch: string, path: string, commit?: string, legacyDraftPath?: string): Promise<GitSkillSnapshot> {
    const parts = scope(branch, path)
    return this.withHead(branch, async head => {
      if (commit && !await this.includes(head, commit)) throw new GitSkillInvalid('找不到该分支的技能源文件版本。')
      const revision = commit ?? head
      const tree = await this.snapshotTree(branch, parts, revision, commit ? legacyDraftPath : undefined)
      return tree && revision ? this.readFiles(tree, commit ?? await this.lastChanged(revision, parts.join('/'))) : emptySnapshot()
    })
  }

  private async makeTree(nodes: Entry[]) {
    const input = nodes.map(entry => `${entry.mode} ${entry.type} ${entry.oid}\t${entry.name}\0`).join('')
    return (await this.checked(['mktree', '-z'], input)).toString('utf8').trim()
  }

  private async combineDraftTrees(current: string, legacy: string, depth = 0): Promise<string> {
    const left = entries(await this.checked(['ls-tree', '-z', current]))
    const right = entries(await this.checked(['ls-tree', '-z', legacy]))
    const byName = new Map(left.map(entry => [entry.name, entry]))
    for (const entry of right) {
      const other = byName.get(entry.name)
      if (!other) byName.set(entry.name, entry)
      else if (other.oid !== entry.oid || other.mode !== entry.mode) {
        // Only merge collection, workspace and author directories. A conflicting package needs review.
        if (depth >= 3 || other.type !== 'tree' || entry.type !== 'tree') throw new GitSkillConflict()
        const oid = await this.combineDraftTrees(other.oid, entry.oid, depth + 1)
        byName.set(entry.name, treeEntry(entry.name, oid))
      }
    }
    return this.makeTree([...byName.values()])
  }

  async consolidateDraftBranches(): Promise<void> {
    const refs = await this.checked(['ls-remote', '--heads', this.remote, 'refs/heads/draft/*'])
    const branches = refs.toString().trimEnd().split('\n').flatMap(line => {
      const ref = legacyDraftRef.exec(line.split('\t')[1] ?? '')
      return ref && Number(ref[2]) <= 4096 ? [ref[1]!] : []
    })
    for (const branch of branches) {
      await this.changeBranch(sharedDraftBranch, head => this.fetchHead(branch, async legacy => {
        if (!legacy) return true
        const merged = !head || await this.includes(legacy, head) ? legacy
          : await this.includes(head, legacy) ? head : await this.mergeDraftHeads(head, legacy, branch)
        const targetRef = `refs/heads/${sharedDraftBranch}`
        const legacyRef = `refs/heads/${branch}`
        const result = await this.git(['push', '--atomic', '--porcelain', '--recurse-submodules=no',
          `--force-with-lease=${targetRef}:${head ?? ''}`, `--force-with-lease=${legacyRef}:${legacy}`,
          this.remote, `${merged}:${targetRef}`, `:${legacyRef}`])
        if (result.status === 0) return true
        if (stalePush.test(result.stdout.toString())) return null
        throw new GitSkillUnavailable()
      }))
    }
  }

  private async mergeDraftHeads(head: string, legacy: string, branch: string) {
    const root = await this.combineDraftTrees(head, legacy)
    return (await this.checked(['commit-tree', root, '-p', head, '-p', legacy, '-F', '-'],
      `Consolidate skill drafts from ${branch}`)).toString('utf8').trim()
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

  async ensureInstalled(path: string, files: GitSkillFiles): Promise<void> {
    const parts = installedSegments(path)
    const folder = fileTree(files, parts[4]!.startsWith('repo_'))
    const entry = folder.get('skill.md')
    if (!entry || entry.name !== 'SKILL.md' || !('content' in entry)) throw new GitSkillInvalid('技能版本缺少 SKILL.md。')
    const proposed = await this.writeFolder(folder, new Set())
    await this.changeBranch('installed', async head => {
      const current = await this.treeAt(head, path)
      if (current === proposed) return true
      if (current) throw new GitSkillConflict()
      const root = await this.putTree(head, parts, proposed)
      return await this.pushCommit('installed', head, root, `Install ${parts[4]} ${parts[5]}`) ? true : null
    })
  }

  async removeInstalled(path: string): Promise<void> {
    const parts = installedSegments(path)
    await this.changeBranch('installed', async head => {
      if (!await this.treeAt(head, path)) return true
      const root = await this.putTree(head, parts, null)
      return await this.pushCommit('installed', head, root, `Remove ${parts[4]} ${parts[5]}`) ? true : null
    })
  }

  async write(branch: string, path: string, baseCommit: string | null, next: GitSkillFiles, message: string): Promise<GitSkillSnapshot> {
    const parts = scope(branch, path)
    const folder = fileTree(next)
    if (branch === 'market' || (baseCommit && !oidPattern.test(baseCommit))) throw new GitSkillInvalid()
    return this.writeTree(branch, parts, baseCommit, message, async base => {
      const previous = base ? entries(await this.checked(['ls-tree', '-r', '-z', base])) : []
      const executables = new Set(previous.filter(entry => entry.mode === '100755').map(entry => entry.name))
      return this.writeFolder(folder, executables)
    })
  }

  async publish(draftBranch: string, draftPath: string, draftCommit: string, marketPath: string, baseCommit: string | null,
    message: string, legacyDraftPath?: string): Promise<GitSkillSnapshot> {
    const draft = scope(draftBranch, draftPath)
    const market = scope('market', marketPath)
    if (draftBranch === 'market' || draft[0] !== market[0] || draft[1] !== market[1] || draft[3] !== market[2]
      || (baseCommit && !oidPattern.test(baseCommit))) throw new GitSkillInvalid()
    return this.withHead(draftBranch, async head => {
      if (!await this.includes(head, draftCommit)) throw new GitSkillInvalid('找不到该分支的技能源文件版本。')
      const tree = await this.snapshotTree(draftBranch, draft, draftCommit, legacyDraftPath)
      if (!tree) throw new GitSkillInvalid('技能版本没有源文件。')
      await this.readFiles(tree, draftCommit)
      return this.writeTree('market', market, baseCommit, message, async () => tree)
    })
  }

  private async draftEntries(head: string, path: string) {
    const tree = await this.treeAt(head, path)
    return tree ? entries(await this.checked(['ls-tree', '-z', tree])) : []
  }

  // Follow only directory moves that preserved this exact skill's tree. A retry may
  // compute a new destination if the author renamed their account before the DB commit.
  private async recoverMovedSkill(branch: string, head: string, from: string, id: string) {
    const workspace = from.split('/').slice(0, 2).join('/')
    const visited = new Set<string>()
    let space = from
    while (!visited.has(space)) {
      visited.add(space)
      const path = `${space}/${id}`
      const history = (await this.checked(['--literal-pathspecs', 'log', '-1', '--format=%H%x00%P%x00%ae%x00%s%x00%b',
        head, '--', path])).toString('utf8').trimEnd()
      if (!history && space === from) return undefined
      const [commit, parent, author, subject, trailer] = history.split('\0')
      if (!commit || !parent || !oidPattern.test(parent) || author !== 'skills@agent-server.invalid' || subject !== moveSubject) {
        throw new GitSkillConflict()
      }
      const original = await this.treeAt(parent, path)
      if (!original || await this.treeAt(commit, path)) throw new GitSkillConflict()
      let next: string
      if (trailer?.startsWith('Skill-Draft-Destination: ')) {
        next = trailer.slice('Skill-Draft-Destination: '.length)
        const parts = draftSpaceParts(branch, next)
        if (parts.slice(0, 2).join('/') !== workspace || await this.treeAt(commit, `${next}/${id}`) !== original) {
          throw new GitSkillConflict()
        }
      } else {
        // Earlier service commits have no trailer. Recover their destination only
        // when the immutable tree at the same workspace and skill id is unambiguous.
        const listed = entries(await this.checked(['--literal-pathspecs', 'ls-tree', '-r', '-d', '-z', commit, '--', workspace]))
        const matches = listed.filter(entry => entry.oid === original && entry.name.split('/').length === 4
          && entry.name.endsWith('/' + id))
        if (matches.length !== 1) throw new GitSkillConflict()
        next = matches[0]!.name.split('/').slice(0, -1).join('/')
        draftSpaceParts(branch, next)
      }
      if (await this.treeAt(head, `${next}/${id}`)) return next
      space = next
    }
    throw new GitSkillConflict()
  }

  private async migrationSources(branch: string, head: string, from: string, ids: Set<string>, destination: Map<string, Entry>) {
    const present = new Set((await this.draftEntries(head, from)).map(entry => entry.name))
    const sources = new Map<string, Set<string>>([[from, new Set([...ids].filter(id => present.has(id)))]])
    const missing = [...ids].filter(id => !present.has(id))
    // Usually missing IDs are skills whose author has not initialized any files.
    // Check them in batches so this case needs only one history lookup per batch.
    for (let i = 0; i < missing.length; i += 128) {
      const batch = missing.slice(i, i + 128)
      const history = await this.checked(['--literal-pathspecs', 'rev-list', '-1', head, '--', ...batch.map(id => `${from}/${id}`)])
      for (const id of batch) {
        const actual = history.length ? await this.recoverMovedSkill(branch, head, from, id) : undefined
        if (!actual) {
          if (destination.has(id)) throw new GitSkillConflict()
          continue
        }
        const selected = sources.get(actual) ?? new Set<string>()
        selected.add(id)
        sources.set(actual, selected)
      }
    }
    return sources
  }

  async moveDraftSpace(branch: string, from: string, to: string, skillIds: string[]): Promise<void> {
    const oldSpace = draftSpaceParts(branch, from)
    const newSpace = draftSpaceParts(branch, to)
    if (oldSpace[0] !== newSpace[0] || oldSpace[1] !== newSpace[1] || skillIds.some(id => !skillIdPattern.test(id))) throw new GitSkillInvalid()
    if (!skillIds.length) return
    const origin = oldSpace.join('/')
    const target = newSpace.join('/')
    const workspace = oldSpace.slice(0, 2)
    if (this.consolidateDrafts && branch === sharedDraftBranch) await this.prepareSharedDraft()
    await this.changeBranch(branch, async head => {
      if (!head) return true
      const destination = new Map((await this.draftEntries(head, target)).map(entry => [entry.name, entry]))
      const sources = await this.migrationSources(branch, head, origin, new Set(skillIds), destination)
      sources.delete(target)
      if (![...sources.values()].some(selected => selected.size)) return true

      const users = new Map((await this.draftEntries(head, workspace.join('/'))).map(entry => [entry.name, entry]))
      for (const [source, selected] of sources) {
        if (!selected.size) continue
        const existing = await this.draftEntries(head, source)
        for (const entry of existing.filter(entry => selected.has(entry.name))) {
          const other = destination.get(entry.name)
          if (entry.type !== 'tree' || (other && (other.type !== 'tree' || other.oid !== entry.oid))) throw new GitSkillConflict()
          destination.set(entry.name, entry)
        }
        const remaining = existing.filter(entry => !selected.has(entry.name))
        const user = source.split('/')[2]!
        if (remaining.length) users.set(user, treeEntry(user, await this.makeTree(remaining)))
        else users.delete(user)
      }
      users.set(newSpace[2]!, treeEntry(newSpace[2]!, await this.makeTree([...destination.values()])))
      const root = await this.putTree(head, workspace, await this.makeTree([...users.values()]))
      const commit = await this.pushCommit(branch, head, root, `${moveSubject}\n\nSkill-Draft-Destination: ${target}`)
      return commit ? true : null
    })
  }

  private async changeBranch<T>(branch: string, change: (head: string | null) => Promise<T | null>): Promise<T> {
    const previous = this.pendingWrites.get(branch) ?? Promise.resolve()
    const work = previous.then(async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        const result = await this.fetchHead(branch, change)
        if (result !== null) return result
      }
      throw new GitSkillConflict()
    })
    const tail = work.then(() => undefined, () => undefined)
    this.pendingWrites.set(branch, tail)
    try { return await work } finally {
      if (this.pendingWrites.get(branch) === tail) this.pendingWrites.delete(branch)
    }
  }

  private async pushCommit(branch: string, head: string | null, root: string, message: string) {
    const parents = head ? ['-p', head] : []
    const commit = (await this.checked(['commit-tree', root, ...parents, '-F', '-'], message)).toString('utf8').trim()
    const ref = `refs/heads/${branch}`
    const result = await this.git(['push', '--porcelain', '--recurse-submodules=no',
      `--force-with-lease=${ref}:${head ?? ''}`, this.remote, `${commit}:${ref}`])
    if (result.status === 0) return commit
    if (stalePush.test(result.stdout.toString())) return null
    throw new GitSkillUnavailable()
  }

  private async writeTree(branch: string, parts: string[], baseCommit: string | null, message: string,
    prepare: (base: string | null) => Promise<string>) {
    if (this.consolidateDrafts && branch === sharedDraftBranch) await this.prepareSharedDraft()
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
      const commit = await this.pushCommit(branch, head, root, message)
      return commit ? this.readFiles(proposed, commit) : null
    })
  }
}
