import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ChevronRight, Database, Ellipsis, FileText, Images, LayoutGrid, LayoutList, Plus, Search, Table2 } from 'lucide-react'
import { libraryIdSchema, type LibraryItem, type LibraryItemType, type LibrarySource } from '@agent-server/protocol'
import { InternalLink, type Navigate } from '../../app/navigation'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectPages, useProjectRequest } from '../projects/queries'
import { AddLibraryItem } from './AddLibraryItem'
import { CreateLibraryPage } from './CreateLibraryPage'
import { LibraryItemDialog } from './LibraryItemDialog'
import { LibraryOverview } from './LibraryOverview'
import { CreateLibrarySpace } from './LibrarySidebar'
import { LibrarySpaceSettings } from './LibrarySpaceSettings'
import { ModelLibraryCreate } from './ModelLibraryCreate'
import { modelCategories, ModelLibraryEmpty, modelPageCategory } from './ModelLibraryEmpty'
import { libraryApi, type LibraryQuery } from './api'
import { libraryFileTypes, libraryItemUrl, libraryRoute, librarySourceUrl, librarySpaceUrl, libraryViewsTitle, type LibraryLocation } from './model'
import type { LibraryDirectory } from './queries'

type Layout = 'list' | 'cards'
type WorkspaceProps = {
  route: string
  directory: LibraryDirectory
  navigate: Navigate
  replaceRoute: (current: string, canonical: string) => void
  chat?: ReactNode
  onChat: (item: LibraryItem) => void
}

const fileTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })
const noItems: LibraryItem[] = []
const listView = { value: 'list', label: '列表视图', icon: LayoutList } as const
const cardView = { value: 'cards', label: '卡片视图', icon: LayoutGrid } as const

export function LibraryWorkspace(props: WorkspaceProps) {
  const [layout, setLayout] = useState<Layout>('list')
  const location = libraryRoute(props.route)
  const key = location.spaceId || location.sourceId || location.view
  return <div className="library-workspace"><LibraryContent key={key} {...props} location={location} layout={layout} setLayout={setLayout} /></div>
}

function LibraryContent({ route, location, directory, navigate, replaceRoute, chat, onChat, layout, setLayout }: WorkspaceProps & {
  location: LibraryLocation
  layout: Layout
  setLayout: (layout: Layout) => void
}) {
  const { sourceId, spaceId, view } = location
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [type, setType] = useState<LibraryQuery['type']>()
  const [sourceFilter, setSourceFilter] = useState('')
  const [knownTypes, setKnownTypes] = useState<LibraryItem['type'][]>([])
  const [modelLayout, setModelLayout] = useState<Layout>('list')
  const [adding, setAdding] = useState<{ types?: readonly LibraryItemType[] }>()
  const [creatingPage, setCreatingPage] = useState(false)
  const [creatingSpace, setCreatingSpace] = useState(false)
  const [settings, setSettings] = useState(false)
  const [open, setOpen] = useState<string>()
  const legacySourceId = sourceId && !libraryIdSchema.safeParse(sourceId).success ? sourceId : undefined
  const loadSource = useCallback((signal: AbortSignal) => libraryApi.source(legacySourceId!, signal), [legacySourceId])
  const sourceLookup = useProjectRequest(loadSource, '加载存储空间失败', 0, !!legacySourceId)
  const loadSpace = useCallback((signal: AbortSignal) => libraryApi.space(spaceId!, signal), [spaceId])
  const detail = useProjectRequest(loadSpace, '加载资料空间失败', 0, !!spaceId)
  const scope = detail.data
  const sources = directory.data ?? []
  const source = sourceLookup.data ?? sources.find((entry) => entry.id === (sourceId ?? scope?.sourceId))
  const modelSource = sourceId && !spaceId && source?.kind === 'model' ? source : undefined
  const modelCategory = modelSource && modelCategories.find((entry) => entry.type === type)
  const activeLayout = modelSource ? modelLayout : layout
  const changeLayout = modelSource ? setModelLayout : setLayout
  const layoutOptions = modelSource ? [cardView, listView] : [listView, cardView]
  const scoped = Boolean(sourceId || spaceId)
  const load = useCallback((cursor: string | undefined, signal: AbortSignal) => libraryApi.items({
    view, sourceId: sourceId ?? (sourceFilter || undefined), spaceId, q: search || undefined, type, cursor,
  }, signal), [view, sourceId, sourceFilter, spaceId, search, type])
  const files = useProjectPages(load, '加载资料失败', 0, !legacySourceId)
  const items = files.page?.items ?? noItems
  const modelEmpty = !!files.page && !items.length && !files.page.nextCursor
    && !files.loading && !files.error && query.trim() === search
  const defaultEmpty = !modelSource && (!sourceId || source || !directory.loading) && files.page && !items.length
  const grouped = !scoped && view !== 'recent'
  const title = scope?.name ?? source?.name ?? (scoped ? '资料空间' : libraryViewsTitle[view])
  const callback = new URLSearchParams(route.split('?')[1]).get('feishu')
  const selectedId = open ?? location.itemId
  const replacePath = useCallback((path: string) => {
    const queryStart = route.indexOf('?')
    replaceRoute(route, path + (queryStart < 0 ? '' : route.slice(queryStart)))
  }, [replaceRoute, route])
  const replaceItemPath = useCallback((id: string) => replacePath(libraryItemUrl(id)), [replacePath])

  useEffect(() => {
    if (sourceId && sourceLookup.data && sourceLookup.data.id !== sourceId) replacePath(librarySourceUrl(sourceLookup.data.id))
    if (spaceId && scope && scope.id !== spaceId) replacePath(librarySpaceUrl(scope.id))
  }, [sourceId, sourceLookup.data, spaceId, scope, replacePath])

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 160)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    if (!modelSource && !type && !search && files.page) setKnownTypes([...new Set(files.page.items.map((item) => item.type))])
  }, [modelSource, type, search, files.page])

  function closeItem() {
    setOpen(undefined)
    if (location.itemId) navigate('/library')
  }

  const add = <button type="button" className="solid-button" disabled={scoped ? !source : !sources.length} onClick={() => setAdding({})}>
    <Plus size={17} />添加资料</button>
  const searchControl = <label className="search-field library-search"><Search size={17} />
    <input type="search" aria-label="搜索资料" placeholder={spaceId ? '搜索此资料空间' : sourceId ? '搜索此存储空间' : '搜索资料名称'}
      value={query} maxLength={120} onChange={(event) => setQuery(event.target.value)} />
  </label>
  return <div className={`library-content${modelSource ? ' model-library-content' : ''}`}>
    {!modelSource && <div className="library-breadcrumb">资料空间{scope && source && <><ChevronRight size={14} />
      <InternalLink href={librarySourceUrl(source.id)} navigate={navigate}>{source.name}</InternalLink></>}</div>}
    <header className="library-heading"><h1>{title}</h1>{!spaceId && <div className="library-actions">{sourceId && searchControl}
      {modelSource ? <ModelLibraryCreate onUpload={() => setAdding({})} onCreatePage={() => setCreatingPage(true)}
        onCreateSpace={() => setCreatingSpace(true)} /> : add}</div>}
      {scope?.role === 'owner' && <button type="button" className="library-button" onClick={() => setSettings(true)}><Ellipsis size={17} />空间操作</button>}
    </header>
    {callback === 'linked' && <p className="library-context" role="status">已连接飞书，打开飞书存储空间添加资料。</p>}
    {callback === 'error' && <p className="library-error" role="alert">连接飞书失败，请从飞书存储空间重试。</p>}
    {!spaceId && <ProjectStatus error={directory.error} loading={directory.loading && !directory.data} reload={directory.reload} label="正在加载来源…" />}
    {legacySourceId && <ProjectStatus error={sourceLookup.error} loading={sourceLookup.loading} reload={sourceLookup.reload} label="正在打开存储空间…" />}
    {spaceId && <ProjectStatus error={detail.error} loading={detail.loading && !scope} reload={detail.reload} label="正在加载资料空间…" />}
    {scope && <LibraryOverview space={scope} items={items} openItem={setOpen} />}
    {(!spaceId || scope) && <section className="library-documents" aria-label="资料列表">
      {!scoped && <div className="library-search-bar">{searchControl}
        <select aria-label="按存储空间筛选" value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)}><option value="">全部存储空间</option>
          {sources.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select>
      </div>}
      {scope && <div className="library-files-heading"><h2>资料</h2><div className="library-actions">{searchControl}{add}</div></div>}
      {scoped && <div className="library-content-toolbar">
        <div className="library-categories" role="group" aria-label="资料类型">{modelSource ? modelCategories.map((entry) =>
          <button type="button" key={entry.label} aria-pressed={entry.type === type} onClick={() => setType(entry.type)}>{entry.label}</button>) : <>
          <button type="button" aria-pressed={!type} onClick={() => setType(undefined)}>全部</button>
          {knownTypes.map((entry) => <button type="button" key={entry} aria-pressed={entry === type} onClick={() => setType(entry)}>{libraryFileTypes[entry]}</button>)}
        </>}</div>
        <div className="library-layout" role="group" aria-label="资料视图">
          {layoutOptions.map(({ value, label, icon: Icon }) => <button type="button" key={value} className="icon-button"
            aria-label={label} aria-pressed={activeLayout === value} onClick={() => changeLayout(value)}><Icon size={18} /></button>)}
        </div>
      </div>}
      <ProjectStatus error={files.error} loading={!files.page && files.loading} reload={files.reload} label="正在加载资料…" />
      {modelCategory && <ModelLibraryEmpty category={modelCategory} visible={modelEmpty} searching={!!search}
        onAdd={() => {
          if (modelCategory === modelPageCategory) setCreatingPage(true)
          else setAdding({ types: modelCategory.type })
        }} />}
      {defaultEmpty && <p className="library-empty">{search || type ? '未找到匹配的资料' : '这里还没有资料'}</p>}
      {items.length > 0 && <LibraryGroups grouped={grouped} scoped={scoped} showSpaces={!!modelSource} layout={scoped ? activeLayout : 'list'}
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
    {adding && <AddLibraryItem sources={sources} sourceId={source?.id} space={scope} uploadTypes={adding.types}
      close={() => setAdding(undefined)} added={() => { setAdding(undefined); files.reload() }} />}
    {creatingPage && modelSource && <CreateLibraryPage sourceId={modelSource.id} close={() => setCreatingPage(false)} created={() => {
      setCreatingPage(false)
      setType(modelPageCategory.type)
      setQuery('')
      setSearch('')
      files.reload()
    }} />}
    {creatingSpace && modelSource && <CreateLibrarySpace source={modelSource} close={() => setCreatingSpace(false)} onCreate={(id) => {
      setCreatingSpace(false)
      directory.reload()
      navigate(librarySpaceUrl(id))
    }} />}
    {selectedId && <LibraryItemDialog id={selectedId} key={selectedId} sources={sources} space={scope}
      close={closeItem} changed={files.reload} onChat={onChat} resolved={!open && location.itemId ? replaceItemPath : undefined} />}
  </div>
}

function LibraryGroups({ grouped, scoped, showSpaces, layout, sources, items, navigate, onOpen }: {
  grouped: boolean
  scoped: boolean
  showSpaces: boolean
  layout: Layout
  sources: LibrarySource[]
  items: LibraryItem[]
  navigate: Navigate
  onOpen: (id: string) => void
}) {
  function rows(entries: LibraryItem[]) {
    return <ul className={`library-entries library-entries-${layout}`}>{entries.map((item) => {
      const source = sources.find((entry) => entry.id === item.sourceId)
      return <LibraryRow key={item.id} item={item} source={source} scoped={scoped} showSpaces={showSpaces} onOpen={onOpen} />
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

function LibraryRow({ item, source, scoped, showSpaces, onOpen }: {
  item: LibraryItem; source?: LibrarySource; scoped: boolean; showSpaces: boolean; onOpen: (id: string) => void
}) {
  const Icon = item.type === 'image' ? Images : item.type === 'spreadsheet' || item.type === 'base' ? Table2 : FileText
  const spaces = source?.spaces.filter((space) => item.spaceIds.includes(space.id)).map((space) => space.name)
  const spaceNames = spaces?.join('、')
  return <li><button type="button" className="library-entry" onClick={() => onOpen(item.id)} aria-label={source && !scoped ? `${item.name}，${source.name}` : item.name}>
    <span aria-hidden className="library-thumbnail" data-type={item.type}><Icon size={20} /></span>
    <span className="library-entry-name"><strong>{item.name}</strong><small>
      {!scoped && source && <span>{source.name} · </span>}
      {showSpaces && spaceNames && <span>{spaceNames} · </span>}
      <time dateTime={item.updatedAt}>{fileTime.format(new Date(item.updatedAt))}</time>
      {!scoped && spaceNames && <span> · {spaceNames}</span>}
    </small></span>
    <span className="library-file-kind">{libraryFileTypes[item.type]}</span><ChevronRight size={17} className="library-entry-arrow" />
  </button></li>
}
