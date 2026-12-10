import { useEffect, useId, useRef, useState } from 'react'
import { AtSign, Box, CodeXml, Ellipsis, PackageCheck, PanelLeftClose, PanelLeftOpen, PencilLine, Plus, Puzzle, Search, Settings, Store } from 'lucide-react'
import { Modal } from '../../app/Modal'
import { catalog, searchPlugins, type Plugin } from './catalog'
import { installedPlugins, pluginDirectoryKey, readDirectory, type CustomPlugin, type Directory } from './local-directory'
import { MarketCatalog } from './MarketCatalog'
import { MarketHeader } from './MarketHeader'
import { ManagedInstalledPlugins } from './ManagedInstalledPlugins'
import { ManagedPluginsWorkspace } from './ManagedPluginsWorkspace'
import { myPluginsRoute, myPluginsUrl } from './plugin-routes'
import { mySkillsRoute, mySkillsUrl } from './skill-routes'
import './plugin-add.css'
import './plugins.css'
import { SkillsWorkspace } from './SkillsWorkspace'

const logos = import.meta.glob<string>('./icons/*.png', { eager: true, import: 'default' })
const sections = [
  { id: 'development', title: '插件开发', icon: CodeXml, items: [
    { id: 'develop-plugins', title: '我的插件', icon: AtSign },
    { id: 'develop-skills', title: '我的技能', icon: Box },
  ] },
  { id: 'installed', title: '已装插件', icon: PackageCheck, items: [
    { id: 'installed-plugins', title: '已安装插件', icon: AtSign },
    { id: 'installed-skills', title: '已安装技能', icon: Box },
  ] },
  { id: 'market', title: '市场', icon: Store, items: [
    { id: 'plugin-market', title: '插件市场', icon: AtSign },
    { id: 'skill-market', title: '技能市场', icon: Box },
  ] },
] as const
type View = typeof sections[number]['items'][number]['id']

function Logo({ plugin }: { plugin: Plugin }) {
  const src = logos['./icons/' + plugin.id + '.png']
  return <span className={'plugin-logo plugin-logo-' + plugin.id} aria-hidden="true">
    {src ? <img src={src} alt="" /> : <Puzzle size={20} />}
  </span>
}

function PluginGrid({ plugins, inspect }: {
  plugins: Plugin[]; inspect: (plugin: Plugin) => void
}) {
  return <div className="plugin-grid">
    {plugins.map(plugin => <div className="plugin-row" key={plugin.id}>
      <button className="plugin-info" type="button" onClick={() => inspect(plugin)}>
        <Logo plugin={plugin} /><span><strong>{plugin.name}</strong><small>{plugin.summary}</small></span>
      </button>
      <button className="icon-button plugin-action" type="button" aria-label={'管理 ' + plugin.name}
        onClick={() => inspect(plugin)}><Ellipsis size={19} /></button>
    </div>)}
  </div>
}

export function PluginWorkspace({ workspaceKey, sidebarOpen, setSidebarOpen, route, navigate }: {
  workspaceKey: string; sidebarOpen: boolean; setSidebarOpen: (open: boolean) => void
  route: string
  navigate: (path: string, keepSidebarOpen?: boolean, historyMode?: 'push' | 'replace') => void
}) {
  const key = pluginDirectoryKey(workspaceKey)
  const [error, setError] = useState('')
  const [directory, setDirectory] = useState<Directory>(() => {
    try { return readDirectory(key) } catch {
      setError('无法读取本地插件记录。请检查浏览器存储权限。')
      return { installed: [], custom: [] }
    }
  })
  const [workspaceView, setWorkspaceView] = useState<View>('plugin-market')
  const skillsRoute = mySkillsRoute(route)
  const pluginsRoute = myPluginsRoute(route)
  const view = skillsRoute ? 'develop-skills' : pluginsRoute ? 'develop-plugins' : workspaceView
  const [sectionsOpen, setSectionsOpen] = useState({ development: true, installed: true, market: true })
  const sidebarId = useId()
  const [query, setQuery] = useState('')
  const [detailId, setDetailId] = useState<string>()
  const [creation, setCreation] = useState<{ view: View; route: string }>()
  const creating = creation?.view === view && creation.route === route
  const [settings, setSettings] = useState(false)
  const restore = useRef<HTMLButtonElement>(null)
  const main = useRef<HTMLElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const entries: CustomPlugin[] = [...catalog, ...directory.custom]
  const installed = installedPlugins(directory)
  const detail = entries.find(plugin => plugin.id === detailId)
  const detailInstalled = !!detailId && directory.installed.includes(detailId)
  const developing = view === 'develop-plugins'
  const results = searchPlugins(installed, query)

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key !== null && event.key !== key) return
      try { setDirectory(readDirectory(key)); setError('') } catch { setError('无法读取本地插件记录。') }
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [key])

  useEffect(() => {
    if (creation && !creating) setCreation(undefined)
  }, [creation, creating])

  function save(update: (current: Directory) => Directory) {
    try {
      const next = update(readDirectory(key))
      localStorage.setItem(key, JSON.stringify(next))
      setDirectory(next)
      setError('')
      return true
    } catch {
      setError('插件记录保存失败，请检查浏览器存储权限后重试。')
      return false
    }
  }

  function setInstalled(id: string, install: boolean) {
    if (save(current => ({ ...current, installed: install ? [...new Set([...current.installed, id])]
      : current.installed.filter(installedId => installedId !== id) }))) setDetailId(undefined)
  }

  function openView(next: View, focus: 'search' | 'heading' | 'dialog' = 'heading') {
    const narrow = window.matchMedia('(max-width: 760px)').matches
    if (next === 'develop-skills' && skillsRoute?.skillId !== undefined && focus !== 'dialog') {
      if (narrow) setSidebarOpen(false)
      backToMySkills(skillsRoute.skillId)
      return
    }
    if (next === 'develop-plugins' && pluginsRoute?.pluginId !== undefined && focus !== 'dialog') {
      if (narrow) setSidebarOpen(false)
      backToMyPlugins(pluginsRoute.pluginId)
      return
    }
    const directoryRoute = skillsRoute || pluginsRoute
    const nextRoute = next === 'develop-skills' ? mySkillsUrl() : next === 'develop-plugins' ? myPluginsUrl() : directoryRoute ? '/plugins' : route
    if (next === 'develop-skills' || next === 'develop-plugins') {
      navigate(nextRoute, true, focus === 'dialog' && (skillsRoute?.skillId || pluginsRoute?.pluginId) ? 'replace' : 'push')
    }
    else {
      setWorkspaceView(next)
      if (directoryRoute) navigate(nextRoute, true)
    }
    setQuery('')
    setDetailId(undefined)
    setCreation(focus === 'dialog' ? { view: next, route: nextRoute } : undefined)
    if (narrow) setSidebarOpen(false)
    requestAnimationFrame(() => {
      if (main.current) main.current.scrollTop = 0
      if (focus === 'search') searchInput.current?.focus({ preventScroll: true })
      else if (focus === 'heading' && narrow) main.current?.querySelector('h1')?.focus({ preventScroll: true })
    })
  }

  function openMySkill(id: string) {
    navigate(mySkillsUrl(id), true)
    window.history.replaceState({ ...window.history.state, mySkillsDetail: true }, '')
  }

  function backToMySkills(id: string) {
    if (mySkillsRoute(window.location.pathname + window.location.search)?.skillId !== id) return
    if (window.history.state?.mySkillsDetail === true) window.history.back()
    else navigate(mySkillsUrl(), true, 'replace')
  }

  function openMyPlugin(id: string) {
    navigate(myPluginsUrl(id), true)
    window.history.replaceState({ ...window.history.state, myPluginsDetail: true }, '')
  }

  function backToMyPlugins(id: string) {
    if (myPluginsRoute(window.location.pathname + window.location.search)?.pluginId !== id) return
    if (window.history.state?.myPluginsDetail === true) window.history.back()
    else navigate(myPluginsUrl(), true, 'replace')
  }

  function closeCreation() {
    setCreation(undefined)
    if (!sidebarOpen) requestAnimationFrame(() => main.current?.querySelector('h1')?.focus({ preventScroll: true }))
  }

  function searchInstalled() {
    setSectionsOpen(previous => ({ ...previous, installed: true }))
    openView('installed-plugins', 'search')
  }

  function closeSide() {
    setSidebarOpen(false)
    requestAnimationFrame(() => restore.current?.focus())
  }

  return <>
    <aside className="sidebar plugin-side" aria-label="插件菜单">
      <header className="sidebar-header">
        <h2>插件</h2>
        <div className="sidebar-actions">
          <button className="icon-button" type="button" aria-label="搜索已安装插件" title="搜索已安装插件"
            onClick={searchInstalled}>
            <Search size={18} />
          </button>
          <button className="icon-button" type="button" aria-label="收起二级菜单" title="收起二级菜单"
            aria-expanded="true" onClick={closeSide}><PanelLeftClose size={18} /></button>
        </div>
      </header>
      <div className="sidebar-scroll">
        <button className="sidebar-item new-link" type="button" aria-haspopup="dialog"
          onClick={() => openView('develop-plugins', 'dialog')}><PencilLine size={17} aria-hidden="true" />新增插件</button>
        <button className="sidebar-item new-link" type="button" aria-haspopup="dialog"
          onClick={() => openView('develop-skills', 'dialog')}><PencilLine size={17} aria-hidden="true" />新增技能</button>
        {sections.map(({ id, title, icon: Icon, items }) => {
          const controls = `${sidebarId}-${id}`
          const expanded = sectionsOpen[id]
          return <section className="plugin-side-section" key={id} aria-label={title}>
            <button className="sidebar-item" type="button" aria-expanded={expanded}
              aria-controls={controls} onClick={() => setSectionsOpen(previous => ({ ...previous, [id]: !previous[id] }))}>
              <Icon size={17} aria-hidden="true" />{title}
            </button>
            <div id={controls} className="plugin-side-links" hidden={!expanded}>
              {items.map(item => {
                const isMySkills = item.id === 'develop-skills'
                const selected = view === item.id
                const entry = <button key={item.id} className={isMySkills ? 'sidebar-row-link' : 'sidebar-item'} type="button"
                  aria-current={selected ? 'page' : undefined} onClick={() => openView(item.id)}>
                  <item.icon size={17} aria-hidden="true" />{item.title}
                </button>
                if (!isMySkills) return entry
                return <div key={item.id} className={'sidebar-row my-skills-row' + (selected ? ' selected' : '')}>
                  {entry}
                  <button className="icon-button sidebar-create-action" type="button" aria-label="新建技能" title="新建技能"
                    aria-haspopup="dialog" onClick={() => openView('develop-skills', 'dialog')}>
                    <Plus size={16} aria-hidden="true" />
                  </button>
                </div>
              })}
            </div>
          </section>
        })}
      </div>
    </aside>
    {sidebarOpen && <button className="mobile-backdrop" type="button" aria-label="关闭二级菜单" onClick={closeSide} />}
    <main className="workspace-main plugin-main" ref={main}>
      {!sidebarOpen && <div className="restore-tools">
        <button className="icon-button" type="button" ref={restore} aria-label="展开二级菜单" title="展开二级菜单"
          aria-expanded="false" onClick={() => setSidebarOpen(true)}><PanelLeftOpen size={19} /></button>
      </div>}
      {(view === 'develop-skills' || view === 'installed-skills') && <SkillsWorkspace key={view}
        workspaceKey={workspaceKey} plugins={installed} developing={view === 'develop-skills'}
        closeSidebarEditor={creating ? closeCreation : undefined} mySkillId={skillsRoute?.skillId}
        openMySkill={openMySkill} backToMySkills={backToMySkills} />}
      {view === 'plugin-market' && <MarketCatalog kind="plugin" workspaceKey={workspaceKey} key={view} />}
      {view === 'skill-market' && <MarketCatalog kind="skill" workspaceKey={workspaceKey} key={view} />}
      {developing && <ManagedPluginsWorkspace workspaceKey={workspaceKey} myPluginId={pluginsRoute?.pluginId}
        openMyPlugin={openMyPlugin} backToMyPlugins={backToMyPlugins} closeSidebarEditor={creating ? closeCreation : undefined} />}
      {view === 'installed-plugins' && <div className="plugin-page">
        <MarketHeader title="已安装插件" icon={Puzzle}
          searchLabel="搜索已安装插件" searchRef={searchInput} query={query} onSearch={setQuery}>
          <button className="icon-button market-action" type="button" title="插件设置" aria-label="插件设置"
            onClick={() => setSettings(true)}><Settings size={17} /></button>
        </MarketHeader>
        {error && <p role="alert">{error}</p>}
        {!!results.length && <PluginGrid plugins={results} inspect={plugin => setDetailId(plugin.id)} />}
        <ManagedInstalledPlugins workspaceKey={workspaceKey} query={query} legacyCount={results.length} />
      </div>}
    </main>
    {settings && <Modal title="插件设置" close={() => setSettings(false)}><div className="plugin-detail">
      <p>管理此浏览器中保存的插件记录。</p>
      {installed.map(plugin => <button className="sidebar-item" key={plugin.id} onClick={() => { setSettings(false); setDetailId(plugin.id) }}><Logo plugin={plugin} />{plugin.name}</button>)}
      {!installed.length && <p>还没有已安装的插件</p>}</div></Modal>}
    {detail && <Modal title={detail.name} close={() => setDetailId(undefined)}><div className="plugin-detail"><Logo plugin={detail} /><p>{detail.summary}</p>
      {detail.endpoint && <p>{detail.endpoint}</p>}
      {!!detail.capabilities.length && <ul>{detail.capabilities.map(capability => <li key={capability}>{capability}</li>)}</ul>}
      <small>{detailInstalled ? '已安装' : '未安装'} · 个人目录记录保存在此浏览器。</small>
      {error && <p role="alert">{error}</p>}
      <div className="plugin-detail-actions">
        <button type="button" className="solid-button" onClick={() => setInstalled(detail.id, !detailInstalled)}>
          {detailInstalled ? '移除插件' : '安装插件'}
        </button>
      </div>
    </div></Modal>}
  </>
}
