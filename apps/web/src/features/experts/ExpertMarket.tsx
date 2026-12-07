import { useEffect, useId, useRef, useState, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react'
import { ArrowLeft, Search } from 'lucide-react'
import type { ExpertMarketClassification, ExpertMarketDomain, ExpertMarketEntry } from '@agent-server/protocol'
import { currentSessionRevision, errorText } from '../../api/client'
import { InternalLink, type Navigate } from '../../app/navigation'
import { expertApi } from './api'
import { ExpertBasicFields } from './ExpertBasicFields'
import { ExpertCard } from './ExpertCard'
import { ExpertDetailResources, ExpertDetailView, ExpertPinButton, ExpertStartChatButton } from './ExpertDetailView'
import { expertMarketDetailUrl, expertMarketUrl, expertUrl, type ExpertTab } from './model'
import { useExpertMarketTaxonomy, useExpertRequest } from './queries'

const loadMarket = (_: null, signal: AbortSignal) => expertApi.market(signal)

export type ExpertMarketFilters = { domainId: string | null; search: string }
type MarketExpertAccess = {
  pinned: boolean
  pinPending: boolean
  version: number
  enabled: boolean
  pin: () => void
  startChat: () => void
}

export function ExpertMarketWorkspace({ id, tab, navigate, selectTab, changed, filters, setFilters, access }: {
  id?: string
  tab: ExpertTab
  navigate: Navigate
  selectTab: Navigate
  changed: () => void
  filters: ExpertMarketFilters
  setFilters: Dispatch<SetStateAction<ExpertMarketFilters>>
  access?: MarketExpertAccess
}) {
  const market = useExpertRequest(id === undefined, null, loadMarket, '专家市场加载失败。')
  const detail = useExpertRequest(!!id, id ?? '', expertApi.marketDetail, '市场专家详情加载失败。')
  const installation = useMarketInstallation(entry => {
    market.update(items => items.map(item => item.id === entry.id ? { ...item, installedVersion: entry.version } : item))
    detail.update(item => item.id === entry.id ? { ...item, installedVersion: entry.version } : item)
    market.reload()
    detail.reload()
    changed()
  })
  return id ? <ExpertMarketDetail id={id} tab={tab} navigate={navigate} selectTab={selectTab} detail={detail}
    installation={installation} access={access} />
    : <ExpertMarket navigate={navigate} market={market} installation={installation} filters={filters} setFilters={setFilters} />
}

function ExpertMarket({ navigate, market, installation, filters, setFilters }: {
  navigate: Navigate
  market: ReturnType<typeof useExpertRequest<ExpertMarketEntry[], null>>
  installation: ReturnType<typeof useMarketInstallation>
  filters: ExpertMarketFilters
  setFilters: Dispatch<SetStateAction<ExpertMarketFilters>>
}) {
  const taxonomy = useExpertMarketTaxonomy()
  const { domainId, search } = filters
  const { error, pending, install } = installation
  const panelId = useId()
  const domains = taxonomy.data ?? []
  const domain = domains.find(item => item.id === domainId)
  const tabs = [{ id: null, name: '全部' }, ...domains]
  const tabId = (id: string | null) => `${panelId}-tab-${id === null ? 'all' : `domain-${id}`}`
  const query = search.trim().toLowerCase()
  const entries = market.data?.filter(entry => (!domain || entry.classification?.domain.id === domain.id)
    && [entry.name, entry.description, entry.author].some(value => value.toLowerCase().includes(query)))
  const groups = entries && (taxonomy.data || taxonomy.error) ? groupMarketEntries(entries, domains) : undefined

  function setDomainId(domainId: string | null) {
    setFilters(filters => ({ ...filters, domainId }))
  }

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break
      case 'ArrowRight': next = (index + 1) % tabs.length; break
      case 'Home': next = 0; break
      case 'End': next = tabs.length - 1; break
      default: return
    }
    const tab = tabs[next]
    if (!tab) return
    event.preventDefault()
    setDomainId(tab.id)
    document.getElementById(tabId(tab.id))?.focus()
  }

  return <>
    <header className="expert-market-header">
      <div className="expert-market-toolbar">
        <h1>专家市场</h1>
        <label className="search-field expert-market-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" aria-label={domain ? `搜索${domain.name}领域的专家` : '搜索市场专家'}
            aria-controls={panelId} placeholder="搜索名称、简介或开发者" value={search}
            onChange={event => {
              const search = event.target.value
              setFilters(filters => ({ ...filters, search }))
            }} />
        </label>
      </div>
      <div role="tablist" aria-label="专家市场领域" className="expert-market-tabs">
        {tabs.map((tab, index) => {
          const active = tab.id === (domain?.id ?? null)
          return <button type="button" key={tabId(tab.id)} role="tab" id={tabId(tab.id)} aria-controls={panelId}
            aria-selected={active} tabIndex={active ? 0 : -1} onClick={() => setDomainId(tab.id)}
            onKeyDown={event => moveTab(event, index)}>{tab.name}</button>
        })}
      </div>
    </header>
    <div role="tabpanel" id={panelId} aria-labelledby={tabId(domain?.id ?? null)}>
      {error && <p className="expert-error" role="alert">{error.message}</p>}
      {taxonomy.error && <MarketLoadError message={taxonomy.error} retry={taxonomy.reload} />}
      {market.error && <MarketLoadError message={market.error} retry={market.reload} />}
      {market.data?.some(entry => entry.capabilities === null) && <p className="expert-market-capability-note" role="status">
        技能和插件信息暂不可用。
      </p>}
      {!groups && !market.error && <p className="expert-empty" role="status">正在加载专家市场…</p>}
      {groups?.length === 0 && <p className="expert-empty" role="status">{query ? '未找到匹配的专家' : '还没有已上架的专家'}</p>}
      <div className="expert-market-groups">
        {groups?.map(group => {
          const category = group.classification?.category
          const headingId = `${panelId}-group-${category ? `category-${category.id}` : 'unclassified'}`
          const categoryName = group.classification?.category.name ?? '待归类'
          const heading = !domain && group.classification ? `${group.classification.domain.name} / ${categoryName}` : categoryName
          return <section key={headingId} aria-labelledby={headingId}>
            <h2 id={headingId}>{heading}</h2>
            <ul className="expert-list expert-card-list">
              {group.entries.map(entry => <MarketCard key={entry.id} entry={entry} busy={pending.has(entry.id)}
                navigate={navigate} install={() => void install(entry)} />)}
            </ul>
          </section>
        })}
      </div>
    </div>
  </>
}

type MarketGroup = { classification: ExpertMarketClassification | null; entries: ExpertMarketEntry[] }

function groupMarketEntries(entries: ExpertMarketEntry[], domains: ExpertMarketDomain[]) {
  const categoryOrder = new Map(domains.flatMap(domain => domain.categories).map((category, index) => [category.id, index]))
  const groups = new Map<string | null, MarketGroup>()
  for (const entry of entries) {
    const classification = entry.classification
    const key = classification?.category.id ?? null
    const group = groups.get(key)
    if (group) group.entries.push(entry)
    else groups.set(key, { classification, entries: [entry] })
  }
  const rank = (group: MarketGroup) => group.classification
    ? categoryOrder.get(group.classification.category.id) ?? categoryOrder.size
    : categoryOrder.size + 1
  return [...groups.values()].sort((first, second) => rank(first) - rank(second))
}

function MarketLoadError({ message, retry }: { message: string; retry: () => void }) {
  return <div className="expert-empty expert-market-load-error"><p role="alert">{message}</p>
    <button type="button" className="text-button" onClick={retry}>重新加载</button>
  </div>
}

type MarketEntryActionProps = {
  entry: ExpertMarketEntry
  busy: boolean
  navigate: Navigate
  install: () => void
}

function MarketCard({ entry, busy, navigate, install }: MarketEntryActionProps) {
  return <ExpertCard expert={entry} href={expertMarketDetailUrl(entry.id)} navigate={navigate} heading="h3"
    metadata={<>{entry.author} · v{entry.version}
      {entry.installedVersion !== null && ` · 已安装 v${entry.installedVersion}`}</>}
    capabilities={entry.capabilities}
    actions={<MarketEntryActions entry={entry} busy={busy} navigate={navigate} install={install} />} />
}

function ExpertMarketDetail({ id, tab, navigate, selectTab, detail, installation, access }: {
  id: string
  tab: ExpertTab
  navigate: Navigate
  selectTab: Navigate
  detail: ReturnType<typeof useExpertRequest<ExpertMarketEntry, string>>
  installation: ReturnType<typeof useMarketInstallation>
  access?: MarketExpertAccess
}) {
  const entry = detail.data
  const { error, pending, install } = installation
  const back = <InternalLink className="expert-button expert-market-back" href={expertMarketUrl} navigate={navigate}>
    <ArrowLeft size={16} aria-hidden="true" />返回专家市场
  </InternalLink>
  if (!entry) return <>{back}{detail.error ? <MarketLoadError message={detail.error} retry={detail.reload} />
    : <p className="expert-empty" role="status">正在加载市场专家…</p>}</>

  const categoryName = entry.classification ? `${entry.classification.domain.name} / ${entry.classification.category.name}` : '待归类'
  const installing = pending.has(entry.id)
  return <ExpertDetailView expert={entry} back={back} statusError={error?.id === id ? error.message : undefined}
    tab={tab} tabUrl={value => expertMarketDetailUrl(id, value)} navigate={selectTab}
    metadata={<>{entry.author} · 已发布 v{entry.version}
      {entry.installedVersion !== null && ` · 已安装 v${entry.installedVersion}`}
      {access?.enabled && access.version !== entry.version && ` · 对话使用 v${access.version}`}</>}
    actions={<>
      {access && <ExpertPinButton pinned={access.pinned} pending={access.pinPending} onClick={access.pin} />}
      <MarketEntryActions entry={entry} busy={installing} navigate={navigate} install={() => void install(entry)} />
      {access && <ExpertStartChatButton disabled={!entry.enabled || !access.enabled || installing} onClick={access.startChat} />}
    </>}
    overview={<div className="expert-form-controls">
      <ExpertBasicFields values={{ name: entry.name, icon: entry.icon, description: entry.description }} categoryName={categoryName} />
    </div>}
    bindings={entry.capabilities ? <>
      <ExpertDetailResources label="绑定技能" empty="暂无可用项" items={entry.capabilities.skills.map(name => ({ key: name, name }))} />
      <ExpertDetailResources label="绑定插件" empty="暂无可用项" items={entry.capabilities.plugins.map(name => ({ key: name, name }))} />
    </> : <p className="expert-no-resources" role="status">技能和插件信息暂不可用。</p>} />
}

function MarketEntryActions({ entry, busy, navigate, install }: MarketEntryActionProps) {
  const installed = entry.installedVersion !== null
  const updateAvailable = entry.installedVersion !== null && entry.installedVersion < entry.version
  return <>
    {(installed || entry.canManage) && <InternalLink className="expert-button" href={expertUrl(entry.id)} navigate={navigate}>
      {entry.canManage ? '管理专家' : '打开已安装专家'}
    </InternalLink>}
    {!entry.canManage && (!installed || updateAvailable) &&
      <button className="expert-button solid-button" type="button" disabled={!entry.enabled || busy} onClick={install}>
        {busy ? '正在保存…' : updateAvailable ? `更新至 v${entry.version}` : '安装'}
      </button>}
  </>
}

function useMarketInstallation(updated: (entry: ExpertMarketEntry) => void) {
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<{ id: string; message: string }>()
  const inFlight = useRef(new Set<string>())
  const onUpdated = useRef(updated)
  useEffect(() => { onUpdated.current = updated }, [updated])

  async function install(entry: ExpertMarketEntry) {
    if (inFlight.current.has(entry.id)) return
    const revision = currentSessionRevision()
    inFlight.current.add(entry.id)
    setPending(new Set(inFlight.current))
    setError(undefined)
    try {
      await expertApi.install(entry.id, true, entry.version)
      if (revision === currentSessionRevision()) onUpdated.current(entry)
    } catch (failure) {
      if (revision === currentSessionRevision()) {
        setError({ id: entry.id, message: errorText(failure, '安装或更新专家失败，请重试。') })
      }
    } finally {
      inFlight.current.delete(entry.id)
      setPending(new Set(inFlight.current))
    }
  }

  return { error, pending, install }
}
