import { createHash } from 'node:crypto'
import { managedSkillCommitSchema, managedSkillFileBytes, managedSkillSourceBytes, repositorySkillMaxEntries,
  type ManagedSkillSources, type MarketItem, type RepositoryMarketSource } from '@agent-server/protocol'
import { z } from 'zod'
import { boundedBytes, discardBody } from '../../adapters/library/http.js'
import { ServiceError } from '../../service-error.js'
import { validateRepositorySkillEntry } from '../managed-skills/validate-source.js'
import { githubSkillArchive } from './github-skill-archive.js'
import { canonicalRepositoryUrl, repositorySkillDirectory } from './links.js'

const invalid = () => new ServiceError('SKILL_SOURCE_INVALID', 422)
const unavailable = () => new ServiceError('MARKET_REPOSITORY_UNAVAILABLE', 502)

const entrySchema = z.object({ path: z.string(), mode: z.string(), type: z.string() })
const githubTreeSchema = z.object({
  truncated: z.boolean(), tree: z.array(entrySchema.extend({ sha: managedSkillCommitSchema, size: z.int().nonnegative().optional() })),
})
const gitlabTreeSchema = z.array(entrySchema.extend({ id: managedSkillCommitSchema }))
type Entry = z.infer<typeof entrySchema> & { size?: number }
type Tree = { commit: string; entries: Entry[]; read: (entry: Entry, signal: AbortSignal, limit: number) => Promise<Buffer> }

function remoteTree(commit: string, entries: (Entry & { sha: string })[], blobUrl: (entry: Entry & { sha: string }) => string, accept = 'application/octet-stream'): Tree {
  const byPath = new Map(entries.map(entry => [entry.path, entry]))
  return { commit, entries, async read({ path }, signal, limit) {
    const entry = byPath.get(path)!
    const body = await bytes(blobUrl(entry), signal, limit, accept)
    const hash = createHash(entry.sha.length === 40 ? 'sha1' : 'sha256')
      .update('blob ' + body.length + '\0').update(body).digest('hex')
    if (hash !== entry.sha) throw unavailable()
    return body
  } }
}

function skillLocation(source: RepositoryMarketSource, item: MarketItem) {
  const url = new URL(canonicalRepositoryUrl(source.gitProvider, source.repoUrl, source.defaultBranch))
  const trusted = (process.env.AGENT_MARKET_REPOSITORY_HOSTS ?? '').split(',').map(host => host.trim().toLowerCase())
  if (url.host !== (source.gitProvider === 'github' ? 'github.com' : 'gitlab.com') && !trusted.includes(url.host)) {
    throw new ServiceError('MARKET_REPOSITORY_HOST_UNTRUSTED', 422)
  }
  const parts = url.pathname.slice(1).split('/').map(decodeURIComponent)
  const repository = source.gitProvider === 'github' ? parts.slice(0, 2).join('/') : parts.join('/')
  const prefix = source.gitProvider === 'github' ? parts.slice(4) : []
  const path = repositorySkillDirectory(item)
  if (path === null) throw new ServiceError('SKILL_ENTRY_INVALID', 422)
  const directory = [...prefix, ...(path ? path.split('/') : [])]
  if (directory.length > 32 || directory.some(part => !part || part === '.' || part === '..' || /[\\/\p{Cc}]/u.test(part))) throw invalid()
  return { url, repository, directory }
}

async function bytes(url: string, signal: AbortSignal, limit: number, accept: string) {
  const response = await fetch(url, { signal, redirect: 'error', credentials: 'omit', headers: { Accept: accept } })
  if (!response.ok) {
    discardBody(response)
    if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
      throw new ServiceError('MARKET_REPOSITORY_RATE_LIMITED', 503)
    }
    throw unavailable()
  }
  try {
    return Buffer.from(await boundedBytes(response, limit))
  } catch (error) {
    if (error instanceof ServiceError && error.status === 413) throw invalid()
    throw unavailable()
  }
}

async function json<T>(url: string, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
  const body = await bytes(url, signal, 2 * managedSkillFileBytes, 'application/json')
  return schema.parse(JSON.parse(body.toString('utf8')))
}

type Location = ReturnType<typeof skillLocation>

async function githubTree(location: Location, ref: string, refType: MarketItem['repoRefType'], signal: AbortSignal): Promise<Tree> {
  const { url, repository, directory } = location
  const base = (url.host === 'github.com' ? 'https://api.github.com' : url.origin + '/api/v3') + '/repos/' + repository
  const qualified = refType === 'commit' ? ref : (refType === 'tag' ? 'tags/' : 'heads/') + ref
  if (url.host === 'github.com') {
    const archive = await githubSkillArchive(repository, directory, refType === 'commit' ? ref : 'refs/' + qualified, signal)
    if (archive) {
      const content = new Map(archive.entries.map(entry => [entry.path, entry.content]))
      return { ...archive, read: async entry => content.get(entry.path)! }
    }
  }
  const resolved = await json(base + '/commits/' + encodeURIComponent(qualified) + '?per_page=1',
    z.object({ sha: managedSkillCommitSchema, commit: z.object({ tree: z.object({ sha: managedSkillCommitSchema }) }) }), signal)
  let tree = resolved.commit.tree.sha
  for (const part of directory) {
    const listing = await json(base + '/git/trees/' + tree, githubTreeSchema, signal)
    if (listing.truncated) throw invalid()
    const child = listing.tree.find(entry => entry.path === part && entry.type === 'tree' && entry.mode === '040000')
    if (!child) throw new ServiceError('SKILL_ENTRY_INVALID', 422)
    tree = child.sha
  }
  const listing = await json(base + '/git/trees/' + tree + '?recursive=1', githubTreeSchema, signal)
  if (listing.truncated) throw invalid()
  return remoteTree(resolved.sha, listing.tree, entry => url.host === 'github.com'
      ? 'https://raw.githubusercontent.com/' + repository + '/' + resolved.sha + '/' +
        [...directory, ...entry.path.split('/')].map(encodeURIComponent).join('/')
      : base + '/git/blobs/' + entry.sha, 'application/vnd.github.raw+json')
}

async function gitlabTree(location: Location, ref: string, refType: MarketItem['repoRefType'], signal: AbortSignal): Promise<Tree> {
  const { url, repository, directory } = location
  const base = url.origin + '/api/v4/projects/' + encodeURIComponent(repository) + '/repository'
  const id = z.object({ id: managedSkillCommitSchema })
  const commit = refType === 'commit' ? managedSkillCommitSchema.parse(ref) :
    (await json(base + (refType === 'tag' ? '/tags/' : '/branches/') + encodeURIComponent(ref),
      z.object({ commit: id }), signal)).commit.id
  const path = directory.join('/')
  const prefix = path ? path + '/' : ''
  const entries: (Entry & { sha: string })[] = []
  for (let page = 1; entries.length <= repositorySkillMaxEntries; page++) {
    const query = new URLSearchParams({ path, ref: commit, recursive: 'true', per_page: '100', page: String(page) })
    const rows = await json(base + '/tree?' + query, gitlabTreeSchema, signal)
    for (const entry of rows) {
      if (!entry.path.startsWith(prefix)) throw invalid()
      entries.push({ ...entry, path: entry.path.slice(prefix.length), sha: entry.id })
    }
    if (rows.length < 100) break
  }
  return remoteTree(commit, entries, entry => base + '/blobs/' + entry.sha + '/raw')
}

function checkEntries(entries: Entry[]) {
  if (entries.length > repositorySkillMaxEntries) throw invalid()
  const paths = new Map<string, Entry>()
  for (const entry of entries) {
    const parts = entry.path.split('/')
    if (entry.path.length > 192 || parts.length > 10 || /[\\:\p{Cc}\p{Cf}]/u.test(entry.path)
      || parts.some(part => !part || part !== part.trim() || Buffer.byteLength(part) > 255 || part === '.' || part === '..'
        || /^(?:\.git|git~1)[. ]*$/i.test(part))) throw invalid()
    const isDirectory = entry.mode === '040000' && entry.type === 'tree'
    const isFile = (entry.mode === '100644' || entry.mode === '100755') && entry.type === 'blob'
    if ((!isFile && !isDirectory) || (entry.size ?? 0) > managedSkillFileBytes) throw invalid()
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
  if (!entries.some(entry => entry.path === 'SKILL.md' && entry.type === 'blob')) throw new ServiceError('SKILL_ENTRY_INVALID', 422)
}

async function readFiles(tree: Tree, signal: AbortSignal) {
  checkEntries(tree.entries)
  const ordered = [...tree.entries].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  const blobs = ordered.filter(entry => entry.type === 'blob')
  if (blobs.reduce((sum, blob) => sum + (blob.size ?? 0), 0) > managedSkillSourceBytes) throw invalid()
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
  validateRepositorySkillEntry(snapshot)
  return snapshot
}

export async function fetchRepositorySkill(source: RepositoryMarketSource, item: MarketItem): Promise<ManagedSkillSources & { commit: string }> {
  if (source.kind !== 'skill' || item.kind !== 'skill' || source.sourceCode !== item.sourceCode) throw invalid()
  const location = skillLocation(source, item)
  const ref = item.repoRefType === 'commit' ? item.repoRef!.toLowerCase() : item.repoRef ?? source.defaultBranch
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 60_000)
  try {
    const fetchTree = source.gitProvider === 'github' ? githubTree : gitlabTree
    const tree = await fetchTree(location, ref, item.repoRefType, controller.signal)
    if (item.repoRefType === 'commit' && tree.commit.toLowerCase() !== ref.toLowerCase()) throw unavailable()
    return await readFiles(tree, controller.signal)
  } catch (error) {
    if (error instanceof ServiceError) throw error
    throw unavailable()
  } finally {
    clearTimeout(timeout)
    controller.abort()
  }
}
