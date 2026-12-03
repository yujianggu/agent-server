import { useEffect, useId, useRef, type Ref } from 'react'
import { businessSystemUrlSchema, type BusinessSystem } from '@agent-server/protocol'
import { Check, ChevronLeft, ChevronRight, ExternalLink, PanelsTopLeft, Search } from 'lucide-react'
import { InternalLink, type Navigate } from '../../app/navigation'
import { DirectoryStatus } from './BusinessSystemQuickList'
import { businessSystemsUrl, businessSystemView, readBusinessSystemsRoute } from './model'
import type { BusinessSystemDirectoryRequest } from './queries'
import './business-systems.css'

export function BusinessSystemsWorkspace({ route, directory, navigate, replaceRoute = navigate, focusRevision }: {
  route: string
  directory: BusinessSystemDirectoryRequest
  navigate: Navigate
  replaceRoute?: Navigate
  focusRevision: number
}) {
  const routeState = readBusinessSystemsRoute(route)
  const { categoryId: requestedCategory, query } = routeState
  const view = directory.data && businessSystemView(directory.data, routeState)
  const main = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const selectedCard = useRef<HTMLElement>(null)
  const lastFocusRevision = useRef(0)
  const selectedSystemId = view?.selectedSystemId
  const categoryId = view?.categoryId
  const page = view?.page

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
  }, [categoryId, focusRevision, page, routeState.systemId, selectedSystemId])

  function browseCategory(path: string) {
    heading.current?.focus({ preventScroll: true })
    navigate(path)
  }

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
          {view && <p className="business-systems-count" role="status">{query?.trim() ? '找到' : '共'} {view.total} 个系统</p>}
        </div>
      </header>
      {!view ? <DirectoryStatus directory={directory} /> : <>
        {view.unavailableSystem && <p className="business-systems-status" role="status">所选系统当前不可用。</p>}
        {view.groups.length ? <div className="business-systems-groups">
          {view.groups.map((group) => <BusinessSystemGroup key={group.id} group={group} selectedSystemId={selectedSystemId}
            selectedCard={selectedCard} showAll={view.overview && group.total > group.systems.length} navigate={browseCategory} />)}
        </div> : <p className="business-systems-status" role="status">{query?.trim() ? '未找到匹配的业务系统' : '暂无业务系统'}</p>}
        {view.pages > 1 && <nav className="business-systems-pagination" aria-label="系统列表分页">
          <button type="button" className="icon-button" aria-label="上一页" disabled={view.page === 1}
            onClick={() => navigate(businessSystemsUrl({ categoryId, query, page: view.page - 1 }))}><ChevronLeft size={16} /></button>
          <span aria-live="polite">{view.page} / {view.pages}</span>
          <button type="button" className="icon-button" aria-label="下一页" disabled={view.page === view.pages}
            onClick={() => navigate(businessSystemsUrl({ categoryId, query, page: view.page + 1 }))}><ChevronRight size={16} /></button>
        </nav>}
      </>}
    </div>
  </main>
}

function BusinessSystemGroup({ group, showAll, navigate, selectedSystemId, selectedCard }: {
  group: ReturnType<typeof businessSystemView>['groups'][number]
  showAll: boolean
  navigate: Navigate
  selectedSystemId?: string
  selectedCard: Ref<HTMLElement>
}) {
  const headingId = useId()
  return <section className="business-systems-group" aria-labelledby={headingId}>
    <header className="business-systems-category-header">
      <h2 id={headingId}>{group.name}</h2>
      <span className="business-systems-count">{group.total} 个系统</span>
      {showAll && <InternalLink className="business-systems-view-all" href={businessSystemsUrl({ categoryId: group.id })}
        navigate={navigate} aria-label={`查看全部${group.name}系统`}>查看全部<ChevronRight size={14} aria-hidden="true" /></InternalLink>}
    </header>
    <ul className="business-systems-grid">
      {group.systems.map((system) => <li key={system.id}>
        <BusinessSystemCard system={system} selected={selectedSystemId === system.id}
          cardRef={selectedSystemId === system.id ? selectedCard : undefined} />
      </li>)}
    </ul>
  </section>
}

function BusinessSystemCard({ system, selected, cardRef }: { system: BusinessSystem; selected: boolean; cardRef?: Ref<HTMLElement> }) {
  const nameId = useId()
  const link = businessSystemUrlSchema.safeParse(system.url)
  return <article className="business-system-card" aria-labelledby={nameId} aria-current={selected ? 'true' : undefined}
    tabIndex={selected ? -1 : undefined} ref={cardRef}>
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
