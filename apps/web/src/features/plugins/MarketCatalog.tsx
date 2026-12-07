import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Box, Check, Copy, ExternalLink, Puzzle, UserRound } from 'lucide-react'
import type { ManagedSkillInstallation, ManagedSkillMarketItem, MarketItem, MarketKind } from '@agent-server/protocol'
import { ApiError, currentSessionRevision, errorText } from '../../api/client'
import { useProjectPages, useProjectRequest } from '../projects/queries'
import { ProjectStatus } from '../projects/ProjectStatus'
import { ManagedMarketCard, ManagedMarketDetails, managedMarketSource } from './ManagedMarketSkill'
import { MarketAdmin } from './MarketAdmin'
import { MarketHeader } from './MarketHeader'
import { managedSkillsApi } from './managed-skills-api'
import { notifyManagedSkillsChanged, useManagedSkillUpdates } from './managed-skill-events'
import { marketApi } from './market-api'
import './market.css'

const publicationDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })
const emptyPage = { items: [], nextCursor: null }

type MarketListingCard = { kind: 'repository'; item: MarketItem } | { kind: 'managed'; item: ManagedSkillMarketItem }
type InstallationChange = { installation: ManagedSkillInstallation | null; revision: number }

function publishedAt(card: MarketListingCard) {
  return card.kind === 'managed' ? card.item.publication.publishedAt : card.item.publishedAt ?? ''
}

function CatalogImage({ url, className, fallback }: { url: string | null; className: string; fallback: ReactNode }) {
  const [failed, setFailed] = useState<string>()
  return <span className={className} aria-hidden="true">
    {url && failed !== url ? <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(url)} /> : fallback}
  </span>
}

function MarketCard({ item, copied, copy }: { item: MarketItem; copied: boolean; copy: (item: MarketItem) => Promise<void> }) {
  const Icon = item.kind === 'skill' ? Box : Puzzle
  return <article className="market-card" aria-label={item.title}>
    <header className="market-card-heading">
      <CatalogImage url={item.iconUrl} className="market-card-icon" fallback={<Icon size={22} />} />
      <div>
        <h2>{item.title}</h2>
        {item.authorName && <p className="market-card-author">
          <CatalogImage url={item.authorAvatarUrl} className="market-card-avatar" fallback={<UserRound size={12} />} />
          <span>{item.authorName}</span>
        </p>}
      </div>
    </header>
    <p className="market-card-description">{item.summary}</p>
    {(item.category || item.tags.length > 0) && <ul className="market-card-labels" aria-label="分类和标签">
      {item.category && <li className="market-card-category">{item.category}</li>}
      {item.tags.map(tag => <li key={tag}>{tag}</li>)}
    </ul>}
    <footer className="market-card-footer">
      <div className="market-card-meta">
        <span>{item.sourceName}</span>
        {item.publishedAt && <time dateTime={item.publishedAt}>{publicationDate.format(new Date(item.publishedAt))}上架</time>}
      </div>
      <div className="market-card-actions">
        <a className="market-card-link" href={item.browseUrl} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={15} aria-hidden="true" />查看仓库
        </a>
        <button type="button" className="icon-button market-copy" aria-label="复制链接" title={copied ? '已复制' : '复制链接'} onClick={() => void copy(item)}>
          {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        </button>
      </div>
    </footer>
  </article>
}

export function MarketCatalog({ kind, workspaceKey }: { kind: MarketKind; workspaceKey?: string }) {
  const [query, setQuery] = useState('')
  const [sourceCode, setSourceCode] = useState('')
  const [category, setCategory] = useState('')
  const [copyNotice, setCopyNotice] = useState<{ id: string; text: string; error: boolean }>()
  const [classification, setClassification] = useState<{ sourceCode: string; values: string[] }>()
  const [managedClassification, setManagedClassification] = useState<{ sourceCode: string; values: string[] }>()
  const [managedAvailable, setManagedAvailable] = useState(true)
  const [managedDetail, setManagedDetail] = useState<ManagedSkillMarketItem>()
  const [installed, setInstalled] = useState<ReadonlyMap<string, InstallationChange>>(() => new Map())
  const [installState, setInstallState] = useState<{ id: string; pending?: 'install' | 'uninstall'; error: string }>()
  const changingInstallation = useRef(false)
  const installationRevision = useRef(0)
  const broadcastingChange = useRef(false)
  const loadSources = useCallback((signal: AbortSignal) => marketApi.sources(kind, signal), [kind])
  const sources = useProjectRequest(loadSources, '市场来源加载失败。')
  const managedSourceOption = kind === 'skill'
  const sourceOptions = sources.data?.sources.map(source => ({
    code: source.sourceCode,
    value: managedSourceOption && source.sourceCode === managedMarketSource.code ? 'repository:' + source.sourceCode : source.sourceCode,
    label: managedSourceOption && source.name === managedMarketSource.name ? source.name + '（仓库链接）' : source.name,
  }))
  const managedFilter = managedSourceOption && sourceCode === managedMarketSource.code
  const repositoryFilter = sourceOptions?.find(source => source.value === sourceCode)
  const enabledSourceCode = managedFilter || repositoryFilter ? sourceCode : ''
  const includeRepository = !managedFilter
  const includeManaged = kind === 'skill' && (!enabledSourceCode || managedFilter)
  const repositorySourceCode = repositoryFilter?.code
  const term = query.trim()
  const load = useCallback(async (cursor: string | undefined, signal: AbortSignal) => {
    if (!includeRepository) return emptyPage
    const page = await marketApi.items({ kind, sourceCode: repositorySourceCode, category, q: term, cursor }, signal)
    if (!cursor && !signal.aborted) setClassification({ sourceCode: enabledSourceCode, values: page.categories })
    return page
  }, [kind, includeRepository, repositorySourceCode, enabledSourceCode, category, term])
  const loadManaged = useCallback(async (cursor: string | undefined, signal: AbortSignal) => {
    if (!includeManaged) return emptyPage
    const revision = installationRevision.current
    const page = await managedSkillsApi.catalog({ q: term, category, cursor }, signal)
    if (!signal.aborted) {
      const received = new Set(page.items.map(item => item.skill.id))
      setInstalled(previous => new Map([...previous].filter(([id, change]) => change.revision > revision || !received.has(id))))
      if (!cursor) {
        setManagedAvailable(page.available !== false)
        setManagedClassification({ sourceCode: enabledSourceCode, values: page.categories })
      }
    }
    return page
  }, [includeManaged, enabledSourceCode, category, term])
  const listing = useProjectPages<MarketItem>(load, '市场条目加载失败。')
  const managedListing = useProjectPages<ManagedSkillMarketItem>(loadManaged, '平台技能加载失败。')
  const reloadManaged = managedListing.reload
  useManagedSkillUpdates(workspaceKey ?? '', useCallback(update => {
    if (kind === 'skill' && update.kind === 'directory' && !broadcastingChange.current) reloadManaged()
  }, [kind, reloadManaged]))
  const repositoryItems = [...new Map(listing.page?.items.map(item => [item.id, item])).values()]
  function withInstallation(item: ManagedSkillMarketItem) {
    const change = installed.get(item.skill.id)
    return change ? { ...item, installation: change.installation } : item
  }
  const managedItems = [...new Map(managedListing.page?.items.map(item => [item.skill.id, item])).values()].map(withInstallation)
  const items: MarketListingCard[] = [
    ...repositoryItems.map(item => ({ kind: 'repository' as const, item })),
    ...managedItems.map(item => ({ kind: 'managed' as const, item })),
  ]
  if (includeManaged && includeRepository) items.sort((left, right) => publishedAt(right).localeCompare(publishedAt(left)))
  const detail = managedDetail && (managedItems.find(item => item.skill.id === managedDetail.skill.id) ?? withInstallation(managedDetail))
  const availableCategories = [...new Set([
    ...(includeRepository && classification?.sourceCode === enabledSourceCode ? classification.values : []),
    ...(includeManaged && managedClassification?.sourceCode === enabledSourceCode ? managedClassification.values : []),
  ])].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const categories = category && !availableCategories.includes(category) ? [...availableCategories, category] : availableCategories
  const loading = (includeRepository && !listing.page && listing.loading)
    || (includeManaged && !managedListing.page && managedListing.loading)
  const kindName = kind === 'skill' ? '技能' : '插件'
  const title = kindName + '市场'

  function reload() {
    sources.reload()
    listing.reload()
    managedListing.reload()
  }

  async function copy(item: MarketItem) {
    try {
      await navigator.clipboard.writeText(item.browseUrl)
      setCopyNotice({ id: item.id, text: '已复制 ' + item.title + ' 的仓库链接。', error: false })
    } catch {
      setCopyNotice({ id: item.id, text: '无法复制链接。可通过「查看仓库」打开并复制地址。', error: true })
    }
  }

  async function changeInstallation(item: ManagedSkillMarketItem, action: 'install' | 'uninstall') {
    if (changingInstallation.current) return
    changingInstallation.current = true
    const id = item.skill.id
    const session = currentSessionRevision()
    setInstallState({ id, pending: action, error: '' })
    try {
      let installation: ManagedSkillInstallation | null = null
      if (action === 'install') installation = await managedSkillsApi.install(id, { source: 'market', version: item.publication.version })
      else await managedSkillsApi.uninstall(id)
      if (session !== currentSessionRevision()) return
      const change = { installation, revision: ++installationRevision.current }
      setInstalled(previous => new Map(previous).set(id, change))
      setManagedDetail(previous => previous?.skill.id === id ? { ...previous, installation } : previous)
      if (workspaceKey) {
        broadcastingChange.current = true
        notifyManagedSkillsChanged(workspaceKey)
      }
      setInstallState(undefined)
    } catch (failure) {
      if (session !== currentSessionRevision()) return
      setInstallState({ id, error: errorText(failure, action === 'install' ? '安装技能失败。' : '卸载技能失败。') })
      if (failure instanceof ApiError && (failure.status === 404 || failure.status === 409)) reloadManaged()
    } finally {
      broadcastingChange.current = false
      changingInstallation.current = false
    }
  }

  function closeDetail(refresh: boolean) {
    setManagedDetail(undefined)
    if (refresh) reloadManaged()
  }

  return <div className="plugin-page market-catalog">
    <MarketHeader title={title} description={kind === 'skill' ? '浏览工作区已上架的技能。' : '浏览工作区已上架的插件。'}
      icon={kind === 'skill' ? Box : Puzzle} searchLabel={'搜索' + kindName} query={query}
      onSearch={value => { setQuery(value.slice(0, 120)); setCopyNotice(undefined) }}>
      {sources.data?.canManage && <MarketAdmin kind={kind} onChanged={reload} />}
    </MarketHeader>
    <div className="market-filters" role="group" aria-label="市场筛选">
      <label>来源<select aria-label="来源" value={enabledSourceCode} disabled={!sources.data && !managedSourceOption}
        onChange={event => { setSourceCode(event.target.value); setCategory(''); setCopyNotice(undefined) }}>
        <option value="">全部来源</option>
        {managedSourceOption && <option value={managedMarketSource.code}>{managedMarketSource.name}</option>}
        {sourceOptions?.map(source => <option value={source.value} key={source.value}>{source.label}</option>)}
      </select></label>
      <label>分类<select aria-label="分类" value={category} onChange={event => { setCategory(event.target.value); setCopyNotice(undefined) }}>
        <option value="">全部分类</option>
        {categories.map(name => <option value={name} key={name}>{name}</option>)}
      </select></label>
    </div>
    <ProjectStatus error={sources.error} loading={false} reload={sources.reload} label="" />
    {loading && <p className="project-status" role="status">正在加载市场条目…</p>}
    {includeRepository && <ProjectStatus error={listing.error} loading={false} reload={listing.reload} label="" />}
    {includeManaged && <ProjectStatus error={managedListing.error} loading={false} reload={managedListing.reload} label="" />}
    {!!items.length && <section aria-label={title + '条目'} className="market-card-grid">
      {items.map(card => card.kind === 'managed'
        ? <ManagedMarketCard key={'managed-' + card.item.skill.id} item={card.item} locked={!!installState?.pending}
          pending={installState?.id === card.item.skill.id ? installState.pending : undefined}
          install={() => void changeInstallation(card.item, 'install')} inspect={() => setManagedDetail(card.item)} />
        : <MarketCard key={'repository-' + card.item.id} item={card.item}
          copied={copyNotice?.id === card.item.id && !copyNotice.error} copy={copy} />)}
    </section>}
    {!loading && !items.length && !listing.error && !managedListing.error && <p className="market-empty">
      {managedFilter && !managedAvailable ? '平台托管技能市场尚未启用。'
        : term || enabledSourceCode || category ? '没有符合条件的' + kindName : '暂无已上架' + kindName}
    </p>}
    {(listing.moreError || managedListing.moreError) && <p className="market-notice" role="alert">{listing.moreError || managedListing.moreError}</p>}
    {(listing.page?.nextCursor || managedListing.page?.nextCursor) && <button type="button" className="market-card-link market-more"
      disabled={loading || listing.moreLoading || managedListing.moreLoading} onClick={() => {
        void listing.loadMore()
        void managedListing.loadMore()
      }}>
      {listing.moreLoading || managedListing.moreLoading ? '正在加载…'
        : listing.moreError || managedListing.moreError ? '重试加载更多' : '加载更多'}
    </button>}
    {copyNotice && <p className="market-notice" role={copyNotice.error ? 'alert' : 'status'}>{copyNotice.text}</p>}
    {installState?.error && installState.id !== detail?.skill.id && <p className="market-notice" role="alert">{installState.error}</p>}
    {detail && <ManagedMarketDetails key={detail.skill.id} item={detail} locked={!!installState?.pending}
      pending={installState?.id === detail.skill.id ? installState.pending : undefined}
      error={installState?.id === detail.skill.id ? installState.error : ''}
      install={() => void changeInstallation(detail, 'install')} uninstall={() => void changeInstallation(detail, 'uninstall')} close={closeDetail} />}
  </div>
}
