import type { MarketItem, RepositoryMarketSource } from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'

const repositorySegment = /^[A-Za-z0-9_.-]+$/
const invalid = () => new ServiceError('INVALID_INPUT', 400)

function decodedSegment(segment: string) {
  try { return decodeURIComponent(segment) }
  catch { throw invalid() }
}

function canonicalTreePath(parts: string[], defaultBranch: string) {
  if (parts[0] !== 'tree') throw invalid()
  const segments = parts.slice(1).map(decodedSegment)
  // The configured branch resolves the boundary between a multi-part branch and the directory.
  const branch = segments[0] === defaultBranch ? [defaultBranch] : defaultBranch.split('/')
  if (!branch.every((value, i) => segments[i] === value)) throw invalid()
  const directory = segments.slice(branch.length)
  if (!directory.length || directory.some(part => !part || part === '.' || part === '..' || /[/\\\p{Cc}]/u.test(part))) throw invalid()
  return ['tree', encodeURIComponent(defaultBranch), ...directory.map(encodeURIComponent)]
}

export function canonicalRepositoryUrl(provider: RepositoryMarketSource['gitProvider'], value: string, defaultBranch: string): string {
  const root = /^https:\/\/[^/?#]+\/([^?#]*)$/i.exec(value)
  if (!root?.[1] || value.includes('\\') || !URL.canParse(value)) throw invalid()
  const url = new URL(value)
  if (url.username || url.password) throw invalid()
  const segments = root[1].replace(/\/$/, '').split('/')
  const repo = provider === 'github' ? segments.slice(0, 2) : segments
  const last = repo.length - 1
  repo[last] = (repo[last] ?? '').replace(/\.git$/, '')
  if (repo.length < 2 || repo.some(segment => !repositorySegment.test(segment) || ['.', '..', '-'].includes(segment))) throw invalid()
  const tree = provider === 'github' && segments.length > 2 ? canonicalTreePath(segments.slice(2), defaultBranch) : []
  url.pathname = '/' + [...repo, ...tree].join('/')
  if (url.href.length > 1024) throw invalid()
  return url.href
}

export function officialRepositoryUrl(provider: RepositoryMarketSource['gitProvider'], value: string) {
  const root = canonicalRepositoryUrl(provider, value, 'main')
  if (provider === 'github' && new URL(root).pathname.split('/').length !== 3) throw invalid()
  return root
}

export function repositorySkillDirectory(item: Pick<MarketItem, 'repoPath' | 'repoPathType'>): string | null {
  if (item.repoPathType === 'directory') return item.repoPath
  const parts = item.repoPath.split('/')
  return parts.pop() === 'SKILL.md' ? parts.join('/') : null
}

export function marketBrowseUrl(source: Pick<RepositoryMarketSource, 'repoUrl' | 'gitProvider' | 'defaultBranch'>,
  item: Pick<MarketItem, 'repoPath' | 'repoPathType' | 'repoRef' | 'repoRefType'>): string {
  if (!item.repoPath && !item.repoRef) return source.repoUrl
  const action = item.repoPathType === 'file' ? 'blob' : 'tree'
  const namespace = item.repoRefType === 'commit' ? null : item.repoRefType === 'tag' ? 'tags' : 'heads'
  const ref = encodeURIComponent(item.repoRef ?? source.defaultBranch)
  const path = item.repoPath ? '/' + item.repoPath.split('/').map(encodeURIComponent).join('/') : ''
  if (source.gitProvider === 'gitlab') {
    const query = namespace ? `?ref_type=${namespace}` : ''
    return `${source.repoUrl}/-/${action}/${ref}${path}${query}`
  }
  const url = new URL(source.repoUrl)
  const [, owner, repository, tree, , ...directory] = url.pathname.split('/')
  if (tree === 'tree' && namespace === 'heads' && (!item.repoRef || item.repoRef === source.defaultBranch) && action === 'tree') {
    return source.repoUrl + path
  }
  const prefix = directory.length ? '/' + directory.join('/') : ''
  const qualifiedRef = namespace ? `refs/${namespace}/${ref}` : ref
  return `${url.origin}/${owner}/${repository}/${action}/${qualifiedRef}${prefix}${path}`
}

export function requireTrustedRepositoryHost(provider: RepositoryMarketSource['gitProvider'], hostName: string) {
  const trusted = (process.env.AGENT_MARKET_REPOSITORY_HOSTS ?? '').split(',').map(host => host.trim().toLowerCase())
  if (hostName !== (provider === 'github' ? 'github.com' : 'gitlab.com') && !trusted.includes(hostName)) {
    throw new ServiceError('MARKET_REPOSITORY_HOST_UNTRUSTED', 422)
  }
}
