import { useEffect, useId, useRef, useState, type Ref } from 'react'
import { businessSystemUrlSchema, type BusinessSystem, type BusinessSystemCategory } from '@agent-server/protocol'
import { Check, ChevronDown, ChevronRight, ExternalLink, PanelsTopLeft, Search } from 'lucide-react'
import type { Navigate } from '../../app/navigation'
import { DirectoryStatus } from './BusinessSystemQuickList'
import { businessSystemsUrl, businessSystemView, readBusinessSystemsRoute } from './model'
import type { BusinessSystemDirectoryRequest } from './queries'
import './business-systems.css'

const categoryPreviewSize = 4

export function BusinessSystemsWorkspace({ route, directory, navigate, replaceRoute = navigate, focusRevision }: {
  route: string
  directory: BusinessSystemDirectoryRequest
  navigate: Navigate
  replaceRoute?: Navigate
  focusRevision: number
}) {
  const routeState = readBusinessSystemsRoute(route)
  const { categoryId: requestedCategory, query } = routeState
  const searching = Boolean(query?.trim())
  const view = directory.data && businessSystemView(directory.data, routeState)
  const main = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const selectedCard = useRef<HTMLElement>(null)
  const lastFocusRevision = useRef(0)
  const selectedSystemId = view?.selectedSystemId
  const categoryId = view?.categoryId
  // Reopen groups when showing new results or revisiting a shortcut.
  const resultsKey = JSON.stringify([categoryId, query, selectedSystemId, focusRevision])

  useEffect(() => {
    const focusRequested = lastFocusRevision.current !== focusRevision
    lastFocusRevision.current = focusRevision
    if (selectedSystemId) {
      selectedCard.current?.focus({ preventScroll: true })
      selectedCard.current?.scrollIntoView({ block: 'nearest' })
    } else {
      main.current?.scrollTo({ top: 0 })
      if (focusRequested && !routeState.systemId) heading.current?.focus({ preventScroll: true })
    }
  }, [categoryId, focusRevision, query, routeState.systemId, selectedSystemId])

  return <main className="workspace-main business-systems-workspace" ref={main}>
    <div className="business-systems-content">
      <header className="business-systems-header">
        <h1 tabIndex={-1} ref={heading}>业务系统</h1>
        <div className="business-systems-toolbar">
          <label className="search-field business-systems-search">
            <Search size={17} aria-hidden="true" />
            <input type="search" aria-label="搜索业务系统" placeholder="搜索系统名称或负责人" value={query ?? ''}
              onChange={(event) => replaceRoute(businessSystemsUrl({ categoryId: categoryId ?? requestedCategory, query: event.target.value }))} />
          </label>
          <select aria-label="系统分类" value={categoryId ?? ''} disabled={!view}
            onChange={(event) => navigate(businessSystemsUrl({ categoryId: event.target.value, query }))}>
            <option value="">全部分类</option>
            {view?.categories.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}
          </select>
          {view && <p className="business-systems-count" role="status">{searching ? '找到' : '共'} {view.total} 个系统</p>}
        </div>
      </header>
      {!view ? <DirectoryStatus directory={directory} /> : <>
        {view.unavailableSystem && <p className="business-systems-status" role="status">所选系统当前不可用。</p>}
        {view.groups.length ? <div className="business-systems-groups" key={resultsKey}>
          {view.groups.map((group) => <BusinessSystemGroup key={group.id} group={group} selectedSystemId={selectedSystemId}
            selectedCard={selectedCard} searching={searching} />)}
        </div> : <p className="business-systems-status" role="status">{searching ? '未找到匹配的业务系统' : '暂无业务系统'}</p>}
      </>}
    </div>
  </main>
}

function BusinessSystemGroup({ group, selectedSystemId, selectedCard, searching }: {
  group: BusinessSystemCategory
  selectedSystemId?: string
  selectedCard: Ref<HTMLElement>
  searching: boolean
}) {
  const headingId = useId()
  const systemsId = useId()
  const [expanded, setExpanded] = useState(true)
  const [showMore, setShowMore] = useState(false)
  const firstRevealedCard = useRef<HTMLElement>(null)
  const preview = group.systems.slice(0, categoryPreviewSize)
  const targetOutsidePreview = selectedSystemId !== undefined && !preview.some(({ id }) => id === selectedSystemId)
  const visibleSystems = showMore || searching || targetOutsidePreview ? group.systems : preview

  useEffect(() => {
    if (showMore) firstRevealedCard.current?.focus()
  }, [showMore])

  return <section className="business-systems-group" aria-labelledby={headingId}>
    <header className="business-systems-category-header">
      <h2 id={headingId}>
        <button type="button" className="business-systems-category-toggle" aria-expanded={expanded} aria-controls={systemsId}
          onClick={() => setExpanded((value) => !value)}>
          <ChevronRight size={17} aria-hidden="true" />
          {group.name}
        </button>
      </h2>
      <span className="business-systems-count">{group.systems.length} 个系统</span>
    </header>
    <div id={systemsId} hidden={!expanded}>
      <ul className="business-systems-grid">
        {visibleSystems.map((system, index) => {
          const selected = selectedSystemId === system.id
          const revealedCard = showMore && index === categoryPreviewSize ? firstRevealedCard : undefined
          return <li key={system.id}>
            <BusinessSystemCard system={system} selected={selected} cardRef={selected ? selectedCard : revealedCard} />
          </li>
        })}
      </ul>
      {visibleSystems.length < group.systems.length &&
        <button type="button" className="business-systems-more" aria-describedby={headingId}
          onClick={() => setShowMore(true)}>
          查看更多<ChevronDown size={16} aria-hidden="true" />
        </button>}
    </div>
  </section>
}

function BusinessSystemCard({ system, selected, cardRef }: { system: BusinessSystem; selected: boolean; cardRef?: Ref<HTMLElement> }) {
  const nameId = useId()
  const link = businessSystemUrlSchema.safeParse(system.url)
  return <article className="business-system-card" aria-labelledby={nameId} aria-current={selected ? 'true' : undefined}
    tabIndex={cardRef ? -1 : undefined} ref={cardRef}>
    <header className="business-system-card-header">
      <span className="business-system-glyph"><PanelsTopLeft size={18} aria-hidden="true" /></span>
      <h3 id={nameId}>{system.name}</h3>
      {selected && <Check className="business-system-located" size={17} aria-hidden="true" />}
    </header>
    <p className="business-system-summary">{system.description?.trim() || '待配置'}</p>
    <dl className="business-system-owners">
      <div><dt>产品负责人</dt><dd>{system.productOwnerName?.trim() || '待配置'}</dd></div>
      <div><dt>技术负责人</dt><dd>{system.technicalOwnerName?.trim() || '待配置'}</dd></div>
    </dl>
    <footer className="business-system-actions">
      {link.success ? <a className="solid-button business-system-open" href={link.data} title={link.data}
        target="_blank" rel="noopener noreferrer" aria-label={`进入系统：${system.name}`}>
        进入系统<ExternalLink size={15} aria-hidden="true" />
      </a> : <span className="business-system-address-status">地址待配置</span>}
    </footer>
  </article>
}
