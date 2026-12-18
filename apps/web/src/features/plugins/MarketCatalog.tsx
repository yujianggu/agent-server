import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Box, Check, Copy, ExternalLink, Puzzle, UserRound } from 'lucide-react'
import { officialMarketSourceNames, type ManagedSkillInstallation, type ManagedSkillMarketItem, type MarketItem, type MarketKind, type SkillMarketItem } from '@agent-server/protocol'
import { Select } from '../../app/Select'
import { ApiError, currentSessionRevision, errorText } from '../../api/client'
import { useProjectPages, useProjectRequest } from '../projects/queries'
import { ProjectStatus } from '../projects/ProjectStatus'
import { ManagedMarketCard, ManagedMarketDetails } from './ManagedMarketSkill'
import { CatalogImage } from './CatalogImage'
import { MarketAdmin } from './MarketAdmin'
import { MarketHeader } from './MarketHeader'
import { RepositoryInstallDialog, useRepositorySkillInstallations } from './RepositorySkillInstallation'
import { SkillTabs } from './SkillTabs'
import { useSkillReplacement } from './SkillReplacement'
import { managedPluginsApi } from './managed-plugins-api'
import { managedSkillsApi } from './managed-skills-api'
import { notifyManagedSkillsChanged, useManagedSkillUpdates } from './managed-skill-events'
import { marketApi } from './market-api'
import { createMarketPageLoader } from './market-pages'
import { pluginEntryPath } from './plugin-sources'
import { skillEntryPath } from './skill-sources'
import './market.css'

const publicationDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })
const reservedSourceLabels = new Set<string>(['全部来源', ...Object.values(officialMarketSourceNames)])

type OfficialCard = Extract<SkillMarketItem, { sourceType: 'official' }>
type InstallationChange = { installation: ManagedSkillInstallation | null; revision: number }

function cardKey(card: SkillMarketItem) {
  return card.sourceType === 'official' ? 'official-' + card.id : 'repository-' + card.item.id
}

function repositorySourceLabel(name: string, officialName?: string) {
  const baseName = name.replace(/（平台 \d+）$/, '')
  return name === officialName || reservedSourceLabels.has(baseName) ? name + '（仓库链接）' : name
}

function MarketCard({ item, officialName, copied, copy, install, installed, updatable }: {
  item: MarketItem; officialName?: string; copied: boolean; copy: (item: MarketItem) => Promise<void>
  install: () => void; installed: boolean; updatable: boolean
}) {
  const code = item.pluginCode || item.skillCode
  const Icon = item.kind === 'skill' ? Box : Puzzle
  const entry = item.kind === 'skill' ? skillEntryPath : pluginEntryPath
  const packageTarget = item.repoPathType === 'directory' || item.repoPath === entry || item.repoPath.endsWith('/' + entry)
  return <article className="market-card" aria-label={item.title}>
    <header className="market-card-heading">
      <CatalogImage url={item.iconUrl} className="market-card-icon" fallback={<Icon size={22} />} />
      <div>
        <h2>{item.version
          ? <button type="button" className="market-card-title" onClick={install}>{item.title}</button>
          : item.title}</h2>
        {item.authorName && <p className="market-card-author">
          <CatalogImage url={item.authorAvatarUrl} className="market-card-avatar" fallback={<UserRound size={12} />} />
          <span>{item.authorName}</span>
        </p>}
      </div>
    </header>
    <p className="market-card-description">{item.summary}</p>
    {(code || item.category || item.tags.length > 0) && <ul className="market-card-labels" aria-label="分类和标签">
      {code && <li>代号 <code>{code}</code></li>}
      {item.category && <li className="market-card-category">{item.category}</li>}
      {item.tags.map(tag => <li key={tag}>{tag}</li>)}
    </ul>}
    <footer className="market-card-footer">
      <div className="market-card-meta">
        <span>{repositorySourceLabel(item.sourceName, officialName)}</span>
        {item.publishedAt && <time dateTime={item.publishedAt}>{publicationDate.format(new Date(item.publishedAt))}上架</time>}
      </div>
      <div className="market-card-actions managed-market-actions">
        <a className="market-card-link" href={item.browseUrl} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={15} aria-hidden="true" />查看仓库
        </a>
        <button type="button" className="icon-button market-copy" aria-label="复制链接" title={copied ? '已复制' : '复制链接'} onClick={() => void copy(item)}>
          {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        </button>
        {(item.version || packageTarget) &&
          <button type="button" className="market-card-link market-skill-install" onClick={install} disabled={!item.version}
            title={item.version ? '预览源文件并选择安装位置' : '请联系管理员先同步该来源'}>
            {!item.version ? '等待管理员同步' : updatable ? '可更新 · 选择位置' : installed ? '已安装 · 选择位置' : '安装'}
          </button>}
      </div>
    </footer>
  </article>
}

export function MarketCatalog({ kind, workspaceKey }: { kind: MarketKind; workspaceKey?: string }) {
  const [query, setQuery] = useState('')
  const [sourceCode, setSourceCode] = useState('')
  const [category, setCategory] = useState('')
  const [copyNotice, setCopyNotice] = useState<{ id: string; text: string; error: boolean }>()
  const [repositoryNotice, setRepositoryNotice] = useState('')
  const [classification, setClassification] = useState<{ sourceCode: string; values: string[] }>()
  const [managedDetail, setManagedDetail] = useState<OfficialCard>()
  const [repositoryDetail, setRepositoryDetail] = useState<MarketItem>()
  const [detailProjectId, setDetailProjectId] = useState<string>()
  const [installed, setInstalled] = useState<ReadonlyMap<string, InstallationChange>>(() => new Map())
  const [installState, setInstallState] = useState<{ id: string; pending?: 'install' | 'uninstall'; error: string }>()
  const changingInstallation = useRef(false)
  const replacement = useSkillReplacement(kind)
  const api = kind === 'plugin' ? managedPluginsApi : managedSkillsApi
  const installationRevision = useRef(0)
  const broadcastingChange = useRef(false)
  const loadSources = useCallback((signal: AbortSignal) => marketApi.sources(kind, signal), [kind])
  const sources = useProjectRequest(loadSources, '市场来源加载失败。')
  const kindName = kind === 'skill' ? '技能' : '插件'
  const availableSources = sources.data?.sources ?? []
  const officialSource = availableSources.find(source => source.sourceType === 'official')
  const selectedSource = availableSources.find(source => source.sourceCode === sourceCode)
  const sourceTabs = [
    { value: '', label: '全部来源' },
    ...availableSources.map(source => ({
      value: source.sourceCode,
      label: source.sourceType === 'repository' ? repositorySourceLabel(source.name, officialSource?.name)
        : source.name === '全部来源' ? '全部来源（官方来源）' : source.name,
    })),
  ]
  const enabledSourceCode = selectedSource?.sourceCode ?? ''
  useEffect(() => {
    if (sources.data && sourceCode !== enabledSourceCode) {
      setSourceCode('')
      setCategory('')
      setCopyNotice(undefined)
    }
  }, [sources.data, sourceCode, enabledSourceCode])
  const includeRepository = selectedSource ? selectedSource.sourceType === 'repository' : availableSources.some(source => source.sourceType === 'repository')
  const repositoryInstallations = useRepositorySkillInstallations(workspaceKey ?? '', includeRepository, kind)
  const repositoryRows = [...(repositoryInstallations.personal.data?.items ?? []), ...(repositoryInstallations.projects.data?.items ?? [])]
  const installedRepositoryIds = new Set(repositoryRows.map(row => row.itemId))
  const updatableIds = new Set(repositoryRows.filter(row => row.latestVersion && row.latestVersion > (row.version ?? 0)).map(row => row.itemId))
  const term = query.trim()
  const reconcileInstallations = useCallback((ids: string[], revision: number) => {
    const received = new Set(ids)
    setInstalled(previous => new Map([...previous].filter(([id, change]) => change.revision > revision || !received.has(id))))
  }, [])
  const load = useCallback(async (cursor: string | undefined, signal: AbortSignal) => {
    const filters = { sourceCode: enabledSourceCode, category, q: term, cursor }
    const revision = installationRevision.current
    const page = kind === 'skill'
      ? await marketApi.skillItems(filters, signal)
      : await marketApi.pluginItems(filters, signal)
    if (!signal.aborted) {
      if (!cursor) setClassification({ sourceCode: enabledSourceCode, values: page.categories })
      reconcileInstallations(page.items.flatMap(card => card.sourceType === 'official' ? [card.item.skill.id] : []), revision)
    }
    return page
  }, [kind, enabledSourceCode, category, term, reconcileInstallations])
  const listEnabled = !!sources.data
  const loadPages = useMemo(() => createMarketPageLoader(load), [load])
  const listing = useProjectPages(loadPages, '市场条目加载失败。', 0, listEnabled)
  const detailId = managedDetail?.item.skill.id
  const loadProjectInstallation = useCallback(async (signal: AbortSignal) => {
    const page = await api.installations(signal, detailProjectId)
    return page.items.find(entry => entry.skill.id === detailId && entry.source === 'market') ?? null
  }, [detailId, detailProjectId, api])
  const projectInstallation = useProjectRequest(loadProjectInstallation, '无法读取项目安装状态。', 0, !!detailId && !!detailProjectId)
  const reloadProjectInstallation = projectInstallation.reload
  const reloadManaged = listing.reload
  useManagedSkillUpdates(workspaceKey ?? '', useCallback(update => {
    if (update.kind === 'directory' && !broadcastingChange.current) {
      reloadManaged()
      if (detailProjectId) reloadProjectInstallation()
    }
  }, [reloadManaged, detailProjectId, reloadProjectInstallation]), kind)
  function withInstallation(item: ManagedSkillMarketItem) {
    const change = installed.get(item.skill.id)
    if (!change && item.installation?.source === 'mine') return { ...item, installation: null }
    return change ? { ...item, installation: change.installation } : item
  }
  const cards = listEnabled ? listing.page?.items ?? [] : []
  const items = [...new Map(cards.map(card => [cardKey(card), card])).values()].map(card =>
    card.sourceType === 'official' ? { ...card, item: withInstallation(card.item) } : card)
  const currentCard = managedDetail && items.find((card): card is OfficialCard =>
    card.sourceType === 'official' && card.id === managedDetail.id && card.item.skill.id === detailId)
  const selectedItem = managedDetail && (currentCard?.item ?? withInstallation(managedDetail.item))
  const detail = selectedItem && detailProjectId ? { ...selectedItem, installation: projectInstallation.data ?? null } : selectedItem
  const availableCategories = [...new Set(classification?.sourceCode === enabledSourceCode ? classification.values : [])]
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const categories = category && !availableCategories.includes(category) ? [...availableCategories, category] : availableCategories
  const loading = (!sources.data && sources.loading) || (listEnabled && !listing.page && listing.loading)
  const title = kindName + '市场'

  function reload() {
    sources.reload()
    listing.reload()
  }

  async function copy(item: MarketItem) {
    try {
      await navigator.clipboard.writeText(item.browseUrl)
      setCopyNotice({ id: item.id, text: '已复制 ' + item.title + ' 的仓库链接。', error: false })
    } catch {
      setCopyNotice({ id: item.id, text: '无法复制链接。可通过「查看仓库」打开并复制地址。', error: true })
    }
  }

  async function changeInstallation(item: ManagedSkillMarketItem, action: 'install' | 'uninstall', projectId?: string) {
    if (action === 'uninstall' && !item.installation) return
    if (changingInstallation.current || !listing.page || listing.loading || (projectId && (projectInstallation.loading || projectInstallation.error))) return
    changingInstallation.current = true
    const id = item.skill.id
    const session = currentSessionRevision()
    setInstallState({ id, pending: action, error: '' })
    try {
      let installation: ManagedSkillInstallation | null = null
      if (action === 'install') {
        const input = { source: 'market' as const, version: item.publication.version }
        const result = await replacement.run({ name: item.skill.name, projectId },
          replacementToken => api.install(id, { ...input, replacementToken }, projectId))
        if (!result) { setInstallState(undefined); return }
        installation = result
      } else if (item.installation) await api.uninstall(id, item.installation, projectId)
      if (session !== currentSessionRevision()) return
      if (projectId) {
        reloadProjectInstallation()
      } else {
        const change = { installation, revision: ++installationRevision.current }
        setInstalled(previous => new Map(previous).set(id, change))
      }
      if (workspaceKey) {
        broadcastingChange.current = true
        notifyManagedSkillsChanged(workspaceKey, { kind: 'directory' }, kind)
      }
      setInstallState(undefined)
    } catch (failure) {
      if (session !== currentSessionRevision()) return
      setInstallState({ id, error: errorText(failure, `${action === 'install' ? '安装' : '卸载'}${kindName}失败。`) })
      if (failure instanceof ApiError && (failure.status === 404 || failure.status === 409)) {
        reloadManaged()
        if (projectId) reloadProjectInstallation()
      }
    } finally {
      broadcastingChange.current = false
      changingInstallation.current = false
    }
  }

  function closeDetail(refresh: boolean) {
    setManagedDetail(undefined)
    setDetailProjectId(undefined)
    setInstallState(previous => previous?.pending ? previous : undefined)
    if (refresh) reloadManaged()
  }

  function selectSource(value: string) {
    if (value === sourceCode) return
    setSourceCode(value)
    setCategory('')
    setCopyNotice(undefined)
    setRepositoryNotice('')
  }

  const filters = <div className="market-filters" role="group" aria-label="市场筛选">
    <Select data-active={!!enabledSourceCode} aria-label="来源" value={enabledSourceCode}
      title={sourceTabs.find(source => source.value === enabledSourceCode)?.label}
      onChange={event => selectSource(event.target.value)}>
      {sourceTabs.map(source => <option value={source.value} key={source.value}>{source.label}</option>)}
    </Select>
    <Select data-active={!!category} aria-label="分类" value={category} title={category || '全部分类'}
      onChange={event => { setCategory(event.target.value); setCopyNotice(undefined) }}>
      <option value="">全部分类</option>
      {categories.map(name => <option value={name} key={name}>{name}</option>)}
    </Select>
  </div>

  const results = <>
    <ProjectStatus error={sources.error} loading={false} reload={sources.reload} label="" />
    {loading && <p className="project-status" role="status">正在加载市场条目…</p>}
    {listEnabled && <ProjectStatus error={listing.error} loading={false} reload={listing.reload} label="" />}
    {!!items.length && <section aria-label={title + '条目'} className="market-card-grid">
      {items.map(card => card.sourceType === 'official'
        ? <ManagedMarketCard key={cardKey(card)} kind={kind} item={card.item} sourceName={card.sourceName} locked={!!installState?.pending || listing.loading}
          pending={!detailProjectId && installState?.id === card.item.skill.id ? installState.pending : undefined}
          install={() => void changeInstallation(card.item, 'install')} inspect={() => setManagedDetail(card)} />
        : <MarketCard key={cardKey(card)} item={card.item} officialName={officialSource?.name}
          install={() => { setRepositoryNotice(''); setRepositoryDetail(card.item) }} installed={installedRepositoryIds.has(card.item.id)}
          updatable={updatableIds.has(card.item.id)} copied={copyNotice?.id === card.item.id && !copyNotice.error} copy={copy} />)}
    </section>}
    {!loading && !items.length && !sources.error && !listing.error && <p className="market-empty">
      {term || enabledSourceCode || category ? '没有符合条件的' + kindName : '暂无已上架' + kindName}
    </p>}
    {listing.moreError && <p className="market-notice" role="alert">{listing.moreError}</p>}
    {listing.page?.nextCursor && <button type="button" className="market-card-link market-more"
      disabled={listing.loading || listing.moreLoading} onClick={() => void listing.loadMore()}>
      {listing.moreLoading ? '正在加载…' : listing.moreError ? '重试加载更多' : '加载更多'}
    </button>}
    {copyNotice && <p className="market-notice" role={copyNotice.error ? 'alert' : 'status'}>{copyNotice.text}</p>}
    {repositoryNotice && <p className="market-notice" role="status">{repositoryNotice}</p>}
    {installState?.error && installState.id !== detail?.skill.id && <p className="market-notice" role="alert">{installState.error}</p>}
  </>

  return <div className="plugin-page market-catalog skill-market-catalog">
    <MarketHeader title={title} description={kind === 'skill' ? '浏览工作区已上架的技能。' : '浏览工作区已上架的插件。'}
      icon={kind === 'skill' ? Box : Puzzle} searchLabel={'搜索' + kindName} query={query}
      searchPlaceholder={'搜索' + kindName + '名称或代号'}
      onSearch={value => { setQuery(value.slice(0, 120)); setCopyNotice(undefined) }}>
      {filters}
      {sources.data?.canManage && <MarketAdmin kind={kind} onChanged={reload} />}
    </MarketHeader>
    <SkillTabs label={kindName + '来源'} options={sourceTabs} value={enabledSourceCode} onChange={selectSource}>{results}</SkillTabs>
    {repositoryDetail && <RepositoryInstallDialog key={repositoryDetail.id} item={repositoryDetail} workspaceKey={workspaceKey ?? ''}
      installations={repositoryInstallations} reloadMarket={reload} close={() => setRepositoryDetail(undefined)}
      onInstalled={row => setRepositoryNotice(`「${row.title}」${row.version ? 'v' + row.version + ' ' : ''}已安装到${row.projectId ? '项目「' + (row.projectName ?? row.projectId) + '」' : '当前账号'}。`)} />}
    {detail && officialSource && <ManagedMarketDetails key={detail.skill.id} kind={kind} item={detail} sourceName={officialSource.name}
      projectId={detailProjectId} onTargetChange={id => { setDetailProjectId(id); setInstallState(undefined) }}
      projectStatus={detailProjectId ? projectInstallation : undefined}
      refreshStatus={{ loading: listing.loading, reload: listing.reload,
        error: listing.error || (!listing.loading && !currentCard ? '该' + kindName + '已不在当前列表中，请重新查找。' : '') }}
      locked={!!installState?.pending || listing.loading || !currentCard}
      pending={installState?.id === detail.skill.id ? installState.pending : undefined}
      error={installState?.id === detail.skill.id ? installState.error : ''}
      install={() => void changeInstallation(detail, 'install', detailProjectId)} uninstall={() => void changeInstallation(detail, 'uninstall', detailProjectId)} close={closeDetail} />}
    {replacement.dialog}
  </div>
}
