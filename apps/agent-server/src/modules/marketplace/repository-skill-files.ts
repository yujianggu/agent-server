import { createHash } from 'node:crypto'
import { inspectPluginStructure, managedSkillCommitSchema, managedSkillFileBytes, managedSkillSourceBytes, repositorySkillMaxEntries,
  type CreateMarketItemInput, type ManagedSkillSources, type MarketItem, type RepositoryMarketSource } from '@agent-server/protocol'
import { z } from 'zod'
import { boundedBytes, discardBody } from '../../adapters/library/http.js'
import { ServiceError } from '../../service-error.js'
import { repositorySkillMetadata, validateRepositorySkillEntry } from '../managed-skills/validate-source.js'
import { validateManagedPlugin } from '../managed-plugins/validate-source.js'
import type { RepositoryDiscovery, SourceSyncError, SyncEntry } from './source-sync-plan.js'
import { githubSkillArchive } from './github-skill-archive.js'
import { withPublicGit } from './github-public-git.js'
import { canonicalRepositoryUrl, repositorySkillDirectory, requireTrustedRepositoryHost } from './links.js'

const invalid = () => new ServiceError('SKILL_SOURCE_INVALID', 422)
const unavailable = () => new ServiceError('MARKET_REPOSITORY_UNAVAILABLE', 502)
const maxScanEntries = 8192
const maxPluginScanEntries = 16384
const pluginEntry = '.codex-plugin/plugin.json'
const skillEntry = 'SKILL.md'
type Kind = RepositoryMarketSource['kind']
const entryPath = (kind: Kind) => kind === 'plugin' ? pluginEntry : skillEntry
const maxScanSkills = 256
const maxScanBytes = 64 * 1024 * 1024
type Selection = Pick<CreateMarketItemInput, 'kind' | 'sourceCode' | 'repoPath' | 'repoPathType' | 'repoRef' | 'repoRefType'>

const entrySchema = z.object({ path: z.string(), mode: z.string(), type: z.string() })
const githubTreeSchema = z.object({
  truncated: z.boolean(), tree: z.array(entrySchema.extend({ sha: managedSkillCommitSchema, size: z.int().nonnegative().optional() })),
})
const gitlabTreeSchema = z.array(entrySchema.extend({ id: managedSkillCommitSchema }))
type Entry = z.infer<typeof entrySchema> & { size?: number; sha?: string }
type Tree = { commit: string; entries: Entry[]; preload?: (entries: Entry[]) => Promise<void>
  read: (entry: Entry, signal: AbortSignal, limit: number) => Promise<Buffer> }

function remoteTree(commit: string, entries: (Entry & { sha: string })[], blobUrl: (entry: Entry & { sha: string }) => string,
  accept = 'application/octet-stream', reuseBlobs = false, cache?: Map<string, Buffer>): Tree {
  const byPath = new Map(entries.map(entry => [entry.path, entry]))
  // Share only repeated objects within this scan, including concurrent reads. File limits, hashes
  // and aggregate byte accounting still apply to each occurrence in the tree.
  const copies = new Map<string, number>()
  const downloads = new Map<string, Promise<Buffer>>()
  if (reuseBlobs) for (const { sha } of entries) copies.set(sha, (copies.get(sha) ?? 0) + 1)
  return { commit, entries, async read({ path }, signal, limit) {
    const entry = byPath.get(path)!
    const cached = cache?.get(path)
    const request = downloads.get(entry.sha) ?? (cached ? Promise.resolve(cached) : bytes(blobUrl(entry), signal, limit, accept))
    const remaining = copies.get(entry.sha) ?? 0
    if (remaining > 1) {
      downloads.set(entry.sha, request)
      copies.set(entry.sha, remaining - 1)
    } else downloads.delete(entry.sha)
    const body = await request
    if (body.length > limit) throw invalid()
    const hash = createHash(entry.sha.length === 40 ? 'sha1' : 'sha256')
      .update('blob ' + body.length + '\0').update(body).digest('hex')
    if (hash !== entry.sha) throw unavailable()
    return body
  } }
}

export function packageDirectory(item: Pick<Selection, 'kind' | 'repoPath' | 'repoPathType'>) {
  if (item.kind === 'skill') return repositorySkillDirectory(item)
  if (item.repoPathType === 'directory') return item.repoPath
  if (item.repoPath === pluginEntry) return ''
  return item.repoPath.endsWith('/' + pluginEntry) ? item.repoPath.slice(0, -pluginEntry.length - 1) : null
}

function skillLocation(source: RepositoryMarketSource, item: Selection) {
  if (source.kind !== item.kind || source.sourceCode !== item.sourceCode) throw invalid()
  const url = new URL(canonicalRepositoryUrl(source.gitProvider, source.repoUrl, source.defaultBranch))
  requireTrustedRepositoryHost(source.gitProvider, url.host)
  const parts = url.pathname.slice(1).split('/').map(decodeURIComponent)
  const repository = source.gitProvider === 'github' ? parts.slice(0, 2).join('/') : parts.join('/')
  const prefix = source.gitProvider === 'github' ? parts.slice(4) : []
  const path = packageDirectory(item)
  if (path === null) throw new ServiceError('SKILL_ENTRY_INVALID', 422)
  const directory = [...prefix, ...(path ? path.split('/') : [])]
  if (directory.length > 32 || directory.some(part => !part || part === '.' || part === '..' || /[\\/\p{Cc}]/u.test(part))) throw invalid()
  return { url, repository, directory, kind: source.kind }
}

async function responseBytes(url: string, signal: AbortSignal, limit: number, accept: string) {
  const response = await fetch(url, { signal, redirect: 'error', credentials: 'omit', headers: { Accept: accept } })
  if (!response.ok) {
    discardBody(response)
    if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
      throw new ServiceError('MARKET_REPOSITORY_RATE_LIMITED', 503)
    }
    throw unavailable()
  }
  try {
    return { body: Buffer.from(await boundedBytes(response, limit)), headers: response.headers }
  } catch (error) {
    if (error instanceof ServiceError && error.status === 413) throw invalid()
    throw unavailable()
  }
}

async function bytes(url: string, signal: AbortSignal, limit: number, accept: string) {
  return (await responseBytes(url, signal, limit, accept)).body
}

async function json<T>(url: string, schema: z.ZodType<T>, signal: AbortSignal, maxBytes = 2 * managedSkillFileBytes): Promise<T> {
  const body = await bytes(url, signal, maxBytes, 'application/json')
  return schema.parse(JSON.parse(body.toString('utf8')))
}

type Location = ReturnType<typeof skillLocation>

function githubBase({ url, repository }: Location) {
  return (url.host === 'github.com' ? 'https://api.github.com' : url.origin + '/api/v3') + '/repos/' + repository
}

function gitlabBase({ url, repository }: Location) {
  return url.origin + '/api/v4/projects/' + encodeURIComponent(repository) + '/repository'
}

function githubRef(ref: string, type: MarketItem['repoRefType']) {
  return type === 'commit' ? ref : (type === 'tag' ? 'tags/' : 'heads/') + ref
}

function githubCommit(base: string, qualified: string, signal: AbortSignal) {
  return json(base + '/commits/' + encodeURIComponent(qualified) + '?per_page=1',
    z.object({ sha: managedSkillCommitSchema, commit: z.object({ tree: z.object({ sha: managedSkillCommitSchema }) }) }), signal)
}

async function gitlabCommit(base: string, ref: string, refType: MarketItem['repoRefType'], signal: AbortSignal) {
  if (refType === 'commit') return managedSkillCommitSchema.parse(ref)
  const path = refType === 'tag' ? '/tags/' : '/branches/'
  const resolved = await json(base + path + encodeURIComponent(ref),
    z.object({ commit: z.object({ id: managedSkillCommitSchema }) }), signal)
  return resolved.commit.id
}

async function githubTree(location: Location, ref: string, refType: MarketItem['repoRefType'], signal: AbortSignal): Promise<Tree> {
  const { url, repository, directory } = location
  const base = githubBase(location)
  const qualified = githubRef(ref, refType)
  if (url.host === 'github.com') {
    const archive = await githubSkillArchive(repository, directory, refType === 'commit' ? ref : 'refs/' + qualified, signal)
    if (archive) {
      const content = new Map(archive.entries.map(entry => [entry.path, entry.content]))
      return { ...archive, read: async entry => content.get(entry.path)! }
    }
  }
  const resolved = await githubCommit(base, qualified, signal)
  if (refType === 'commit' && resolved.sha !== ref) throw unavailable()
  return githubResolvedTree(location, resolved, signal, false)
}

async function githubResolvedTree(location: Location, resolved: Awaited<ReturnType<typeof githubCommit>>,
  signal: AbortSignal, scan: boolean): Promise<Tree> {
  const { url, repository, directory } = location
  const base = githubBase(location)
  let tree = resolved.commit.tree.sha
  for (const part of directory) {
    const listing = await json(base + '/git/trees/' + tree, githubTreeSchema, signal)
    if (listing.truncated) throw invalid()
    const child = listing.tree.find(entry => entry.path === part && entry.type === 'tree' && entry.mode === '040000')
    if (!child) throw new ServiceError('SKILL_ENTRY_INVALID', 422)
    tree = child.sha
  }
  const plugins = scan && location.kind === 'plugin'
  const listing = await json(base + '/git/trees/' + tree + '?recursive=1', githubTreeSchema, signal,
    plugins ? 8 * managedSkillFileBytes : undefined)
  if (listing.truncated) throw invalid()
  // A catalog can contain thousands of files. Use a bounded, pinned archive only as a cache.
  // The Git tree remains authoritative and remoteTree verifies each blob hash, even on a hit.
  let cache: Map<string, Buffer> | undefined
  if (plugins && url.host === 'github.com' && listing.tree.length > 256 && listing.tree.length <= maxPluginScanEntries) {
    const archive = await githubSkillArchive(repository, directory, resolved.sha, signal, true)
    if (archive?.commit === resolved.sha) cache = new Map(archive.entries.map(entry => [entry.path, entry.content]))
  }
  return remoteTree(resolved.sha, listing.tree, entry => url.host === 'github.com'
      ? 'https://raw.githubusercontent.com/' + repository + '/' + resolved.sha + '/' +
        [...directory, ...entry.path.split('/')].map(encodeURIComponent).join('/')
      : base + '/git/blobs/' + entry.sha, 'application/vnd.github.raw+json', scan && url.host === 'github.com', cache)
}

function gitlabPagination(headers: Headers, page: number, count: number) {
  const next = headers.get('x-next-page')
  const size = Number(headers.get('x-per-page') ?? 100)
  const pages = headers.get('x-total-pages')
  const link = /;\s*rel="?next"?/i.test(headers.get('link') ?? '')
  if ((headers.has('x-page') && Number(headers.get('x-page')) !== page)
    || !Number.isInteger(size) || size < 1 || count > size
    || (next && next !== String(page + 1)) || (next === '' && link)) throw invalid()
  const more = next !== null ? !!next : link || (pages ? page < Number(pages) : count === size)
  if ((more && !count) || (pages && more !== (page < Number(pages)))) throw invalid()
  return more
}

async function gitlabTree(location: Location, ref: string, refType: MarketItem['repoRefType'], signal: AbortSignal, scan = false): Promise<Tree> {
  const { directory } = location
  const base = gitlabBase(location)
  const commit = await gitlabCommit(base, ref, refType, signal)
  const path = directory.join('/')
  const prefix = path ? path + '/' : ''
  const entries: (Entry & { sha: string })[] = []
  const limit = scan ? scanLimit(location.kind) : repositorySkillMaxEntries
  let total: number | undefined
  for (let page = 1; ; page++) {
    if (page > Math.ceil(limit / 100) + 1) throw invalid()
    const query = new URLSearchParams({ path, ref: commit, recursive: 'true', per_page: '100', page: String(page) })
    const { body, headers } = await responseBytes(base + '/tree?' + query, signal, 2 * managedSkillFileBytes, 'application/json')
    const rows = gitlabTreeSchema.parse(JSON.parse(body.toString('utf8')))
    if (headers.has('x-total')) {
      const expected = Number(headers.get('x-total'))
      if (!Number.isInteger(expected) || expected < 0 || expected > limit || (total !== undefined && total !== expected)) throw invalid()
      total = expected
    }
    if (entries.length + rows.length > limit) throw invalid()
    for (const entry of rows) {
      if (!entry.path.startsWith(prefix)) throw invalid()
      entries.push({ ...entry, path: entry.path.slice(prefix.length), sha: entry.id })
    }
    if (!gitlabPagination(headers, page, rows.length)) break
  }
  if (total !== undefined && total !== entries.length) throw invalid()
  if (scan && path && !entries.length) throw new ServiceError('SKILL_ENTRY_INVALID', 422)
  return remoteTree(commit, entries, entry => base + '/blobs/' + entry.sha + '/raw')
}

function safePath(path: string, scan: boolean) {
  const parts = path.split('/')
  if ((scan ? Buffer.byteLength(path) > 1024 : path.length > 192) || parts.length > (scan ? 32 : 10)
    || /[\\:\p{Cc}\p{Cf}\p{Cs}]/u.test(path)
    || parts.some(part => !part || part !== part.trim() || Buffer.byteLength(part) > 255 || part === '.' || part === '..'
      || /^(?:\.git|git~1)[. ]*$/i.test(part))) throw invalid()
}

function scanLimit(kind: Kind) {
  return kind === 'plugin' ? maxPluginScanEntries : maxScanEntries
}

function checkEntries(entries: Entry[], kind: Kind, scan = false) {
  if (entries.length > (scan ? scanLimit(kind) : repositorySkillMaxEntries)) throw invalid()
  const paths = new Map<string, Entry>()
  for (const entry of entries) {
    safePath(entry.path, scan)
    const isDirectory = entry.mode === '040000' && entry.type === 'tree'
    const isFile = (entry.mode === '100644' || entry.mode === '100755') && entry.type === 'blob'
    if ((!isFile && !isDirectory) || (!scan && (entry.size ?? 0) > managedSkillFileBytes)) throw invalid()
    const key = entry.path.normalize('NFC').toLowerCase()
    if (paths.has(key)) throw invalid()
    paths.set(key, entry)
  }
  for (const entry of entries) {
    const separator = entry.path.lastIndexOf('/')
    if (separator === -1) continue
    const parent = entry.path.slice(0, separator)
    const folder = paths.get(parent.normalize('NFC').toLowerCase())
    if (folder?.type !== 'tree' || folder.path !== parent) throw invalid()
  }
  if (!scan && !entries.some(entry => entry.path === entryPath(kind) && entry.type === 'blob')) throw new ServiceError('SKILL_ENTRY_INVALID', 422)
}

async function readFiles(tree: Tree, signal: AbortSignal, kind: Kind) {
  checkEntries(tree.entries, kind)
  const ordered = [...tree.entries].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  const blobs = ordered.filter(entry => entry.type === 'blob')
  if (blobs.reduce((sum, blob) => sum + (blob.size ?? 0), 0) > managedSkillSourceBytes) throw invalid()
  await tree.preload?.(blobs)
  const files: ManagedSkillSources['files'] = []
  let total = 0
  for (let start = 0; start < blobs.length; start += 4) {
    const batch = await Promise.all(blobs.slice(start, start + 4).map(async entry => {
      const limit = Math.min(managedSkillFileBytes, managedSkillSourceBytes - total)
      const body = await tree.read(entry, signal, limit)
      if (body.subarray(0, 60).toString('ascii').startsWith('version https://git-lfs.github.com/spec/v1\n')) throw invalid()
      total += body.length
      if (total > managedSkillSourceBytes) throw invalid()
      return { path: entry.path, content: body.toString('base64'), executable: entry.mode === '100755' }
    }))
    files.push(...batch)
  }
  const snapshot = { commit: tree.commit, directories: ordered.filter(entry => entry.type === 'tree').map(entry => entry.path), files }
  return snapshot
}

async function withRepository<T>(source: RepositoryMarketSource, item: Selection,
  read: (location: Location, ref: string, signal: AbortSignal) => Promise<T>, scan = false) {
  const location = skillLocation(source, item)
  const ref = item.repoRefType === 'commit' ? item.repoRef!.toLowerCase() : item.repoRef ?? source.defaultBranch
  const controller = new AbortController()
  const publicPlugins = scan && source.kind === 'plugin' && source.gitProvider === 'github' && location.url.host === 'github.com'
  const timeout = setTimeout(() => controller.abort(), publicPlugins ? 180_000 : 60_000)
  try {
    return await read(location, ref, controller.signal)
  } catch (error) {
    if (error instanceof ServiceError) throw error
    throw unavailable()
  } finally {
    clearTimeout(timeout)
    controller.abort()
  }
}

export function fetchRepositorySkillCode(source: RepositoryMarketSource, input: CreateMarketItemInput): Promise<string> {
  return withRepository(source, input, async (location, ref, signal) => {
    const parts = [...location.directory, ...entryPath(source.kind).split('/')]
    const github = source.gitProvider === 'github'
    const base = github ? githubBase(location) : gitlabBase(location)
    const path = github
      ? '/contents/' + parts.map(encodeURIComponent).join('/')
      : '/files/' + encodeURIComponent(parts.join('/')) + '/raw'
    // Raw endpoints accept ambiguous short names. Resolve the default branch in the same namespace as full downloads.
    const type = input.repoRefType
    const revision = type === 'commit' ? ref : github
      ? (await githubCommit(base, githubRef(ref, type), signal)).sha
      : await gitlabCommit(base, ref, type, signal)
    const body = await bytes(base + path + '?ref=' + encodeURIComponent(revision), signal, managedSkillFileBytes,
      github ? 'application/vnd.github.raw+json' : 'application/octet-stream')
    if (source.kind === 'plugin') return pluginName(body)
    return validateRepositorySkillEntry({ directories: [], files: [{ path: 'SKILL.md', content: body.toString('base64') }] })
  })
}

export function fetchRepositorySkill(source: RepositoryMarketSource, item: MarketItem): Promise<ManagedSkillSources & { commit: string }> {
  return withRepository(source, item, async (location, ref, signal) => {
    const fetchTree = source.gitProvider === 'github' ? githubTree : gitlabTree
    const tree = await fetchTree(location, ref, item.repoRefType, signal)
    if (item.repoRefType === 'commit' && tree.commit.toLowerCase() !== ref.toLowerCase()) throw unavailable()
    const files = await readFiles(tree, signal, source.kind)
    if (source.kind === 'plugin') pluginMetadata(files)
    else validateRepositorySkillEntry(files)
    return files
  })
}

function manifestText(body: Buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(body) }
  catch { throw new ServiceError('PLUGIN_PACKAGE_INVALID', 422) }
}

function pluginName(body: Buffer) {
  // Manual card validation reads only the manifest. Referenced files are checked during full sync.
  const { name } = inspectPluginStructure([pluginEntry], manifestText(body))
  if (!name) throw new ServiceError('PLUGIN_PACKAGE_INVALID', 422)
  return name
}

function label(value: string, max: number) {
  return value.replace(/[\s\p{Cc}\p{Cf}\p{Cs}]+/gu, ' ').trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
}

function pluginMetadata(files: ManagedSkillSources) {
  const body = files.files.find(entry => entry.path === pluginEntry)!
  const info = inspectPluginStructure(files.files.map(entry => entry.path), manifestText(Buffer.from(body.content, 'base64')))
  if (info.errors.length) throw new ServiceError('PLUGIN_PACKAGE_INVALID', 422)
  let compatibility = info.reasons[0]
  if (info.executable) {
    try { validateManagedPlugin(info.name, files, true) }
    catch (error) {
      if (!(error instanceof ServiceError)) throw error
      compatibility = '此插件仅支持预览（' + error.code + '）。'
    }
  }
  return { skillCode: info.name, title: label(info.displayName, 80) || info.name,
    summary: label(info.description, 500) || info.name, authorName: label(info.authorName, 128) || null,
    upstreamVersion: info.version, ...(compatibility ? { compatibility: label(compatibility, 500) } : {}) }
}

function packageRoots(tree: Tree, kind: Kind) {
  checkEntries(tree.entries, kind, true)
  const paths = new Set(tree.entries.filter(entry => entry.type === 'blob').map(entry => entry.path))
  const roots: string[] = []
  const entry = entryPath(kind)
  for (const path of paths) {
    if (path !== entry && !path.endsWith('/' + entry)) continue
    const prefix = path.slice(0, -entry.length)
    // Embedded plugins (including fixtures) and the skills they own are part of the outer package.
    const parts = prefix ? prefix.slice(0, -1).split('/') : []
    const parents = parts.map((_, i) => parts.slice(0, i + 1).join('/') + '/')
    const candidates = ['', ...parents]
    if (kind === 'plugin') candidates.pop()
    if (candidates.some(parent => paths.has(parent + pluginEntry))) continue
    roots.push(prefix)
  }
  if (roots.length > maxScanSkills) throw invalid()
  return roots.sort()
}

function subtree(tree: Tree, prefix: string, count: (bytes: number) => void): Tree {
  const entries = tree.entries.filter(entry => entry.path.startsWith(prefix))
    .map(entry => ({ ...entry, path: entry.path.slice(prefix.length) }))
  return { commit: tree.commit, entries, preload: tree.preload, async read(entry, signal, limit) {
    const body = await tree.read({ ...entry, path: prefix + entry.path }, signal, limit)
    count(body.length)
    return body
  } }
}

// readFiles sorts relative paths and records the executable bit. The upstream commit and parent path
// are deliberately outside the digest so unrelated commits and directory moves do not bump versions.
function contentHash({ directories, files }: ManagedSkillSources) {
  const hash = createHash('sha256').update(JSON.stringify(directories))
  for (const file of files) hash.update(JSON.stringify([file.path, !!file.executable, file.content]))
  return hash.digest('hex')
}

async function scanPackages(tree: Tree, root: string, signal: AbortSignal, kind: Kind): Promise<RepositoryDiscovery> {
  const roots = packageRoots(tree, kind)
  const entries: SyncEntry[] = []
  const errors: SourceSyncError[] = []
  let total = 0
  function count(bytes: number) {
    total += bytes
    if (total > maxScanBytes) throw invalid()
  }
  for (const prefix of roots) {
    const repoPath = [root, prefix.slice(0, -1)].filter(Boolean).join('/')
    if (repoPath) safePath(repoPath, true)
    if (roots.some(other => other !== prefix && (prefix.startsWith(other) || other.startsWith(prefix)))) {
      errors.push({ repoPath, errorCode: 'MARKET_SYNC_NESTED', message: '技能目录相互嵌套，请分别放在独立目录中。' })
      continue
    }
    try {
      const files = await readFiles(subtree(tree, prefix, count), signal, kind)
      const metadata = kind === 'plugin' ? pluginMetadata(files) : repositorySkillMetadata(files)
      entries.push({ ...metadata, repoPath, files, contentHash: contentHash(files) })
    } catch (error) {
      if (!(error instanceof ServiceError) || total > maxScanBytes) throw error
      if (kind === 'plugin' && error.status === 422) {
        const message = error.code === 'PLUGIN_PACKAGE_INVALID'
          ? '请检查插件清单及其引用的文件。' : '请检查插件文件的路径、类型、数量和大小限制。'
        errors.push({ repoPath, errorCode: error.code, message })
        continue
      }
      if (error.code !== 'SKILL_ENTRY_INVALID') throw error
      errors.push({ repoPath, errorCode: error.code, message: '无法解析 SKILL.md 中的技能名称或说明。' })
    }
  }
  return { commit: tree.commit, entries, errors }
}

function gitRetryable(error: unknown) {
  if (error instanceof ServiceError) return error.code === 'MARKET_REPOSITORY_RATE_LIMITED'
  const cause = error instanceof TypeError ? error.cause as NodeJS.ErrnoException | undefined : undefined
  return ['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED',
    'EAI_AGAIN', 'ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH'].includes(cause?.code ?? '')
}

export async function discoverRepositorySkills(source: RepositoryMarketSource, skillsRoot: string,
  commit?: string, unchangedCommit?: string): Promise<RepositoryDiscovery> {
  if (source.sourceType !== 'repository') throw invalid()
  if (skillsRoot) safePath(skillsRoot, true)
  if (commit !== undefined && !managedSkillCommitSchema.safeParse(commit).success) throw invalid()
  const selection: Selection = { kind: source.kind, sourceCode: source.sourceCode, repoPath: skillsRoot, repoPathType: 'directory',
    repoRef: commit ?? null, repoRefType: commit ? 'commit' : 'branch' }
  // Recovery always needs the full pinned snapshot, even if the branch points to the same commit.
  const unchanged: RepositoryDiscovery | undefined = !commit && unchangedCommit
    ? { commit: unchangedCommit, entries: [], unchanged: true } : undefined
  return withRepository(source, selection, async (location, ref, signal) => {
    if (source.gitProvider !== 'github') {
      const sha = await gitlabCommit(gitlabBase(location), ref, selection.repoRefType, signal)
      if (unchanged && sha === unchanged.commit) return unchanged
      const tree = await gitlabTree(location, sha, 'commit', signal, true)
      return scanPackages(tree, skillsRoot, signal, source.kind)
    }
    const http = new AbortController()
    const httpSignal = AbortSignal.any([signal, http.signal])
    let pinned = commit
    try {
      const resolved = await githubCommit(githubBase(location), githubRef(ref, selection.repoRefType), httpSignal)
      if (commit && resolved.sha !== commit) throw unavailable()
      if (unchanged && resolved.sha === unchanged.commit) return unchanged
      pinned = resolved.sha
      const tree = await githubResolvedTree(location, resolved, httpSignal, true)
      return await scanPackages(tree, skillsRoot, httpSignal, source.kind)
    } catch (error) {
      if (signal.aborted || location.url.host !== 'github.com' || !gitRetryable(error)) throw error
      // Stop concurrent downloads and rescan one immutable tree. Never mix HTTP and Git files.
      http.abort()
      return withPublicGit(location.repository, location.directory, pinned ?? ref, !!pinned, signal,
        scanLimit(source.kind), snapshot => scanPackages(snapshot, skillsRoot, signal, source.kind), unchanged)
        .catch(failure => {
          if (error instanceof ServiceError && failure instanceof ServiceError && failure.status === 502) throw error
          throw failure
        })
    }
  }, true)
}
