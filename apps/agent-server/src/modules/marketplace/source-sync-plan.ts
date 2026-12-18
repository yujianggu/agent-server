import type { ManagedSkillSources, MarketItemStatus } from '@agent-server/protocol'

export type SyncEntry = {
  skillCode: string
  compatibility?: string
  plugin?: { packageVersion: string; packageDigest: string; pluginSkills: { id: string; path: string }[] }
  repoPath: string
  title: string
  summary: string
  authorName: string | null
  upstreamVersion: string | null
  contentHash: string
  files: ManagedSkillSources
}

export type SourceSyncError = { repoPath: string; errorCode: string; message: string; skillCode?: string }
export type RepositoryDiscovery = { commit: string; entries: SyncEntry[]; errors?: SourceSyncError[]; unchanged?: true }

export type ExistingSyncCard = {
  id: string
  skillCode: string
  repoPath: string
  status: MarketItemStatus
  version: number | null
  contentHash: string | null
  manual: boolean
}

export type SourceSyncAction = {
  kind: 'create' | 'update' | 'restore' | 'unchanged' | 'unlist' | 'manual' | 'excluded' | 'error'
  skillCode: string
  version: number | null
  entry?: SyncEntry
  current?: ExistingSyncCard
  errorCode?: string
  message?: string
  repoPath?: string
}

function entryAction(entry: SyncEntry, current: ExistingSyncCard | undefined, conflict: string | undefined,
  excluded: boolean): SourceSyncAction {
  const { skillCode, repoPath } = entry
  const prior = { skillCode, repoPath, current, version: current?.version ?? null }
  if (excluded) return { ...prior, kind: 'excluded' }
  if (conflict) return { ...prior, kind: 'error', errorCode: 'MARKET_SYNC_CONFLICT', message: conflict }
  if (!current) return { ...prior, entry, kind: 'create', version: 1 }
  const changed = current.version === null || current.contentHash !== entry.contentHash
  const version = (current.version ?? 0) + Number(changed)
  const kind = current.manual ? 'manual' : current.status === 'unlisted' ? 'restore'
    : changed || current.repoPath !== repoPath ? 'update' : 'unchanged'
  return { ...prior, entry, version, kind }
}

function removalActions(discovery: RepositoryDiscovery, published: ExistingSyncCard[], missing: ExistingSyncCard[]): SourceSyncAction[] {
  const incomplete = !!discovery.errors?.length
  const abnormal = !discovery.entries.length || (missing.length >= 5 && missing.length * 2 >= published.length)
  if (incomplete || abnormal) {
    if (!missing.length && (incomplete || discovery.entries.length)) return []
    return [{ kind: 'error', skillCode: '', version: null, errorCode: 'MARKET_SYNC_REMOVAL_GUARD',
      message: incomplete ? '部分作品解析失败，已暂停自动下架。' : '扫描结果为空或移除数量异常，已暂停自动下架。' }]
  }
  return missing.map(current => ({ kind: 'unlist', current, repoPath: current.repoPath,
    skillCode: current.skillCode, version: current.version }))
}

// Older cards may use a package directory and its entry file as two different paths.
// A directory shared by multiple IDs cannot be claimed by any one of them.
export function directoryConflict(existing: readonly Pick<ExistingSyncCard, 'id' | 'repoPath'>[]) {
  const owners = new Map<string, string | null>()
  for (const { id, repoPath } of existing) owners.set(repoPath, owners.has(repoPath) ? null : id)
  return (path: string, id?: string) => {
    const owner = owners.get(path)
    return owner !== undefined && owner !== id ? '此路径已关联其他代号，已保留原卡片。' : undefined
  }
}

export function planSourceSync(discovery: RepositoryDiscovery, existing: readonly ExistingSyncCard[], excluded: ReadonlySet<string>,
  conflictAt = directoryConflict(existing)) {
  const byCode = new Map(existing.map(card => [card.skillCode, card]))
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  const paths = new Set<string>()
  for (const { skillCode, repoPath } of discovery.entries) {
    if (seen.has(skillCode)) duplicates.add(skillCode)
    seen.add(skillCode)
    paths.add(repoPath)
  }
  const actions = discovery.entries.map(entry => {
    const current = byCode.get(entry.skillCode)
    const conflict = duplicates.has(entry.skillCode) ? '多个目录声明了相同的代号。'
      : conflictAt(entry.repoPath, current?.id)
        ?? (current?.version === null && current.repoPath !== entry.repoPath ? '手动创建的同代号卡片使用其他路径。' : undefined)
    return entryAction(entry, current, conflict, excluded.has(entry.skillCode))
  })
  for (const error of discovery.errors ?? []) {
    actions.push({ ...error, kind: 'error', skillCode: error.skillCode ?? '', version: null })
  }
  // A rename at the same path needs explicit intervention. Never auto-withdraw its previous card.
  const published = existing.filter(card => card.version !== null && card.status === 'published' && !card.manual && !excluded.has(card.skillCode))
  const missing = published.filter(card => !seen.has(card.skillCode) && !paths.has(card.repoPath))
  return { actions: [...actions, ...removalActions(discovery, published, missing)] }
}
