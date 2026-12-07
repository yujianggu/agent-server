import type { MarketItem, MarketSource } from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'

const repositorySegment = /^[A-Za-z0-9_.-]+$/

export function canonicalRepositoryUrl(provider: MarketSource['gitProvider'], value: string): string {
  const invalid = () => new ServiceError('INVALID_INPUT', 400)
  const root = /^https:\/\/[^/?#]+\/([^?#]*)$/i.exec(value)
  if (!root?.[1] || !URL.canParse(value)) throw invalid()
  const url = new URL(value)
  if (url.username || url.password) throw invalid()
  const segments = root[1].replace(/\/$/, '').split('/')
  const last = segments.length - 1
  segments[last] = (segments[last] ?? '').replace(/\.git$/, '')
  if (segments.length < 2 || (provider === 'github' && segments.length !== 2)
    || segments.some(segment => !repositorySegment.test(segment) || ['.', '..', '-'].includes(segment))) throw invalid()
  url.pathname = '/' + segments.join('/')
  if (url.href.length > 1024) throw invalid()
  return url.href
}

export function marketBrowseUrl(source: Pick<MarketSource, 'repoUrl' | 'gitProvider' | 'defaultBranch'>,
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
  const qualifiedRef = namespace ? `refs/${namespace}/${ref}` : ref
  return `${source.repoUrl}/${action}/${qualifiedRef}${path}`
}
