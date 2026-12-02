import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ChevronRight, Database, Ellipsis, FileText, Images, LayoutGrid, LayoutList, Plus, Search, Table2 } from 'lucide-react'
import type { LibraryItem, LibrarySource } from '@agent-server/protocol'
import { InternalLink, type Navigate } from '../../app/navigation'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectPages, useProjectRequest } from '../projects/queries'
import { AddLibraryItem } from './AddLibraryItem'
import { LibraryItemDialog } from './LibraryItemDialog'
import { LibraryOverview } from './LibraryOverview'
import { LibrarySpaceSettings } from './LibrarySpaceSettings'
import { libraryApi } from './api'
import { libraryFileTypes, libraryRoute, librarySourceUrl, libraryViewsTitle, type LibraryLocation } from './model'
import type { LibraryDirectory } from './queries'

type Layout = 'list' | 'cards'
type WorkspaceProps = {
  route: string
  directory: LibraryDirectory
  navigate: Navigate
  chat?: ReactNode
  onChat: (item: LibraryItem) => void
}

const fileTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })
const noItems: LibraryItem[] = []

export function LibraryWorkspace(props: WorkspaceProps) {
  const [layout, setLayout] = useState<Layout>('list')
  const location = libraryRoute(props.route)
  const key = location.spaceId || location.sourceId || location.view
  return <div className="library-workspace"><LibraryContent key={key} {...props} location={location} layout={layout} setLayout={setLayout} /></div>
}

function LibraryContent({ route, location, directory, navigate, chat, onChat, layout, setLayout }: WorkspaceProps & {
  location: LibraryLocation
  layout: Layout
  setLayout: (layout: Layout) => void
}) {
  const { sourceId, spaceId, view } = location
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [type, setType] = useState<LibraryItem['type']>()
  const [sourceFilter, setSourceFilter] = useState('')
  const [knownTypes, setKnownTypes] = useState<LibraryItem['type'][]>([])
  const [adding, setAdding] = useState(false)
  const [settings, setSettings] = useState(false)
  const [open, setOpen] = useState<string>()
  const loadSpace = useCallback((signal: AbortSignal) => libraryApi.space(spaceId!, signal), [spaceId])
  const detail = useProjectRequest(loadSpace, '加载资料空间失败', 0, !!spaceId)
  const scope = detail.data
  const sources = directory.data ?? []
  const source = sources.find((entry) => entry.id === (sourceId ?? scope?.sourceId))
  const scoped = Boolean(sourceId || spaceId)
  const load = useCallback((cursor: string | undefined, signal: AbortSignal) => libraryApi.items({
    view, sourceId: sourceId ?? (sourceFilter || undefined), spaceId, q: search || undefined, type, cursor,
  }, signal), [view, sourceId, sourceFilter, spaceId, search, type])
  const files = useProjectPages(load, '加载资料失败')
  const items = files.page?.items ?? noItems
  const grouped = !scoped && view !== 'recent'
  const title = scope?.name ?? source?.name ?? (scoped ? '资料空间' : libraryViewsTitle[view])
  const callback = new URLSearchParams(route.split('?')[1]).get('feishu')
  const selectedId = open ?? location.itemId

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 160)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    if (!type && !search && files.page) setKnownTypes([...new Set(files.page.items.map((item) => item.type))])
  }, [type, search, files.page])

  function closeItem() {
    setOpen(undefined)
    if (location.itemId) navigate('/library')
  }

  const add = <button type="button" className="solid-button" disabled={scoped ? !source : !sources.length} onClick={() => setAdding(true)}>
    <Plus size={17} />添加资料</button>
  const searchControl = <label className="search-field library-search"><Search size={17} />
    <input type="search" aria-label="搜索资料" placeholder={spaceId ? '搜索此资料空间' : sourceId ? '搜索此存储空间' : '搜索资料名称'}
      value={query} maxLength={120} onChange={(event) => setQuery(event.target.value)} />
  </label>
  return <div className="library-content">
    <div className="library-breadcrumb">资料空间{scope && source && <><ChevronRight size={14} />
      <InternalLink href={librarySourceUrl(source.id)} navigate={navigate}>{source.name}</InternalLink></>}</div>
    <header className="library-heading"><h1>{title}</h1>{!spaceId && <div className="library-actions">{sourceId && searchControl}{add}</div>}
      {scope?.role === 'owner' && <button type="button" className="library-button" onClick={() => setSettings(true)}><Ellipsis size={17} />空间操作</button>}
    </header>
    {callback === 'linked' && <p className="library-context" role="status">已连接飞书，打开飞书存储空间添加资料。</p>}
    {callback === 'error' && <p className="library-error" role="alert">连接飞书失败，请从飞书存储空间重试。</p>}
    {!spaceId && <ProjectStatus error={directory.error} loading={directory.loading && !directory.data} reload={directory.reload} label="正在加载来源…" />}
    {spaceId && <ProjectStatus error={detail.error} loading={detail.loading && !scope} reload={detail.reload} label="正在加载资料空间…" />}
    {scope && <LibraryOverview space={scope} items={items} openItem={setOpen} />}
    {(!spaceId || scope) && <section className="library-documents" aria-label="资料列表">
      {!scoped && <div className="library-search-bar">{searchControl}
        <select aria-label="按存储空间筛选" value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)}><option value="">全部存储空间</option>
          {sources.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select>
      </div>}
      {scope && <div className="library-files-heading"><h2>资料</h2><div className="library-actions">{searchControl}{add}</div></div>}
      {scoped && <div className="library-content-toolbar">
        <div className="library-categories" role="group" aria-label="资料类型"><button type="button" aria-pressed={!type} onClick={() => setType(undefined)}>全部</button>
          {knownTypes.map((entry) => <button type="button" key={entry} aria-pressed={entry === type} onClick={() => setType(entry)}>{libraryFileTypes[entry]}</button>)}
        </div>
        <div className="library-layout" role="group" aria-label="资料视图">
          <button type="button" className="icon-button" aria-label="列表视图" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}><LayoutList size={18} /></button>
          <button type="button" className="icon-button" aria-label="卡片视图" aria-pressed={layout === 'cards'} onClick={() => setLayout('cards')}><LayoutGrid size={18} /></button>
        </div>
      </div>}
      <ProjectStatus error={files.error} loading={!files.page && files.loading} reload={files.reload} label="正在加载资料…" />
      {files.page && !items.length && <p className="library-empty">{search || type ? '未找到匹配的资料' : '这里还没有资料'}</p>}
      {items.length > 0 && <LibraryGroups grouped={grouped} scoped={scoped} layout={scoped ? layout : 'list'}
        sources={sources} items={items} onOpen={setOpen} navigate={navigate} />}
      {files.moreError && <p className="library-error" role="alert">{files.moreError}</p>}
      {files.page?.nextCursor && <button type="button" className="library-button library-more" disabled={files.moreLoading}
        onClick={() => void files.loadMore()}>{files.moreLoading ? '正在加载…' : '加载更多'}</button>}
    </section>}
    {scope && chat && <div className="library-chat-slot">{chat}</div>}
    {settings && scope && <LibrarySpaceSettings space={scope} close={() => setSettings(false)} renamed={() => {
      setSettings(false)
      directory.reload()
      detail.reload()
    }} archived={() => {
      setSettings(false)
      directory.reload()
      navigate(librarySourceUrl(scope.sourceId))
    }} />}
    {adding && <AddLibraryItem sources={sources} sourceId={source?.id} space={scope} close={() => setAdding(false)}
      added={() => { setAdding(false); files.reload() }} />}
    {selectedId && <LibraryItemDialog id={selectedId} key={selectedId} sources={sources} space={scope}
      close={closeItem} changed={files.reload} onChat={onChat} />}
  </div>
}

function LibraryGroups({ grouped, scoped, layout, sources, items, navigate, onOpen }: {
  grouped: boolean
  scoped: boolean
  layout: Layout
  sources: LibrarySource[]
  items: LibraryItem[]
  navigate: Navigate
  onOpen: (id: string) => void
}) {
  function rows(entries: LibraryItem[]) {
    return <ul className={`library-entries library-entries-${layout}`}>{entries.map((item) => {
      const source = sources.find((entry) => entry.id === item.sourceId)
      return <LibraryRow key={item.id} item={item} source={source} scoped={scoped} onOpen={onOpen} />
    })}</ul>
  }
  if (!grouped || !sources.length) return rows(items)
  return <div className="library-groups">{sources.map((source) => {
    const entries = items.filter((item) => item.sourceId === source.id)
    if (!entries.length) return null
    return <section key={source.id} aria-label={source.name}>
      <h3><InternalLink className="library-group-link" href={librarySourceUrl(source.id)} navigate={navigate}>
        <Database size={15} />{source.name}<ChevronRight size={14} /></InternalLink></h3>
      {rows(entries)}
    </section>
  })}</div>
}

function LibraryRow({ item, source, scoped, onOpen }: { item: LibraryItem; source?: LibrarySource; scoped: boolean; onOpen: (id: string) => void }) {
  const Icon = item.type === 'image' ? Images : item.type === 'spreadsheet' || item.type === 'base' ? Table2 : FileText
  const spaces = source?.spaces.filter((space) => item.spaceIds.includes(space.id)).map((space) => space.name)
  return <li><button type="button" className="library-entry" onClick={() => onOpen(item.id)} aria-label={source && !scoped ? `${item.name}，${source.name}` : item.name}>
    <span aria-hidden className="library-thumbnail" data-type={item.type}><Icon size={20} /></span>
    <span className="library-entry-name"><strong>{item.name}</strong><small>
      {!scoped && source && <span>{source.name} · </span>}
      <time dateTime={item.updatedAt}>{fileTime.format(new Date(item.updatedAt))}</time>
      {!scoped && !!spaces?.length && <span> · {spaces.join('、')}</span>}
    </small></span>
    <span className="library-file-kind">{libraryFileTypes[item.type]}</span><ChevronRight size={17} className="library-entry-arrow" />
  </button></li>
}
