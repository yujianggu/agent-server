import { useEffect, useId, useRef, useState } from 'react'
import { AtSign, Box, Ellipsis, PackageCheck, PanelLeftClose, PanelLeftOpen, Puzzle, Search, Settings, Store } from 'lucide-react'
import { Modal } from '../../app/Modal'
import { catalog, searchPlugins, type Plugin } from './catalog'
import { customPlugin, readDirectory, type CustomPlugin, type Directory } from './local-directory'
import { MarketCatalog } from './MarketCatalog'
import { MarketHeader } from './MarketHeader'
import { PluginAdd } from './PluginAdd'
import './plugins.css'
import { SkillsWorkspace } from './SkillsWorkspace'

const logos = import.meta.glob<string>('./icons/*.png', { eager: true, import: 'default' })
const sections = [
  { id: 'mine', title: '我的插件', toggleLabel: '我的插件分组', icon: PackageCheck, items: [
    { id: 'my-plugins', title: '我的插件', icon: AtSign },
    { id: 'my-skills', title: '我的技能', icon: Box },
  ] },
  { id: 'market', title: '市场', toggleLabel: '市场', icon: Store, items: [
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

function InstalledPluginGrid({ plugins, inspect }: {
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

export function PluginWorkspace({ workspaceKey, sidebarOpen, setSidebarOpen }: {
  workspaceKey: string; sidebarOpen: boolean; setSidebarOpen: (open: boolean) => void
}) {
  const key = 'plugin-directory.v1.' + workspaceKey
  const [error, setError] = useState('')
  const [directory, setDirectory] = useState<Directory>(() => {
    try { return readDirectory(key) } catch {
      setError('无法读取本地插件记录。请检查浏览器存储权限。')
      return { installed: [], custom: [] }
    }
  })
  const [view, setView] = useState<View>('plugin-market')
  const [sectionsOpen, setSectionsOpen] = useState({ market: true, mine: true })
  const sidebarId = useId()
  const [query, setQuery] = useState('')
  const [detail, setDetail] = useState<CustomPlugin>()
  const [settings, setSettings] = useState(false)
  const restore = useRef<HTMLButtonElement>(null)
  const main = useRef<HTMLElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const entries = [...catalog, ...directory.custom]
  const installed = directory.installed.flatMap(id => entries.filter(entry => entry.id === id))
  const results = searchPlugins(installed, query)

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key !== null && event.key !== key) return
      try { setDirectory(readDirectory(key)); setError('') } catch { setError('无法读取本地插件记录。') }
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [key])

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

  function toggle(plugin: Plugin) {
    const remove = directory.installed.includes(plugin.id)
    if (save(current => ({ ...current, installed: remove ? current.installed.filter(id => id !== plugin.id)
      : [...new Set([...current.installed, plugin.id])] }))) setDetail(undefined)
  }

  function openView(next: View, focus: 'search' | 'heading' = 'heading') {
    setView(next)
    setQuery('')
    const narrow = window.matchMedia('(max-width: 760px)').matches
    if (narrow) setSidebarOpen(false)
    requestAnimationFrame(() => {
      if (main.current) main.current.scrollTop = 0
      if (focus === 'search') searchInput.current?.focus({ preventScroll: true })
      else if (narrow) main.current?.querySelector('h1')?.focus({ preventScroll: true })
    })
  }

  function searchInstalled() {
    setSectionsOpen(previous => ({ ...previous, mine: true }))
    openView('my-plugins', 'search')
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
        {sections.map(({ id, title, toggleLabel, icon: Icon, items }) => {
          const controls = `${sidebarId}-${id}`
          const expanded = sectionsOpen[id]
          return <section className="plugin-side-section" key={id} aria-label={title}>
            <button className="sidebar-item" type="button" aria-label={toggleLabel} aria-expanded={expanded}
              aria-controls={controls} onClick={() => setSectionsOpen(previous => ({ ...previous, [id]: !previous[id] }))}>
              <Icon size={17} aria-hidden="true" />{title}
            </button>
            <div id={controls} className="plugin-side-links" hidden={!expanded}>
              {items.map(item => <button key={item.id} className="sidebar-item" type="button"
                aria-current={view === item.id ? 'page' : undefined} onClick={() => openView(item.id)}>
                <item.icon size={17} aria-hidden="true" />{item.title}
              </button>)}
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
      {view === 'my-skills' && <SkillsWorkspace workspaceKey={workspaceKey} plugins={installed} />}
      {view === 'plugin-market' && <MarketCatalog kind="plugin" key={view} />}
      {view === 'skill-market' && <MarketCatalog kind="skill" key={view} />}
      {view === 'my-plugins' && <div className="plugin-page">
        <MarketHeader title="我的插件" icon={Puzzle}
          searchLabel="搜索已安装插件" searchRef={searchInput} query={query} onSearch={setQuery}>
          <button className="icon-button market-action" type="button" title="插件设置" aria-label="插件设置"
            onClick={() => setSettings(true)}><Settings size={17} /></button>
          <PluginAdd onAdd={entry => {
            const plugin = customPlugin(entry, 'custom-' + crypto.randomUUID())
            if (!save(current => ({ custom: [...current.custom, plugin], installed: [...current.installed, plugin.id] }))) {
              throw new Error('插件保存失败，请检查浏览器存储权限后重试。')
            }
            setDetail(plugin)
          }} />
        </MarketHeader>
        {error && <p role="alert">{error}</p>}
        <InstalledPluginGrid plugins={results} inspect={setDetail} />
        {!results.length && <p className="plugin-empty">{query.trim() ? '没有匹配的已安装插件' : '还没有已安装的插件'}</p>}
      </div>}
    </main>
    {settings && <Modal title="插件设置" close={() => setSettings(false)}><div className="plugin-detail">
      <p>已安装的插件保存在此浏览器的当前工作区。选择插件即可管理。</p>
      {installed.map(plugin => <button className="sidebar-item" key={plugin.id} onClick={() => { setSettings(false); setDetail(plugin) }}><Logo plugin={plugin} />{plugin.name}</button>)}
      {!installed.length && <p>还没有已安装的插件</p>}</div></Modal>}
    {detail && <Modal title={detail.name} close={() => setDetail(undefined)}><div className="plugin-detail"><Logo plugin={detail} /><p>{detail.summary}</p>
      {detail.endpoint && <p>{detail.endpoint}</p>}
      {!!detail.capabilities.length && <ul>{detail.capabilities.map(capability => <li key={capability}>{capability}</li>)}</ul>}
      <small>添加状态仅保存在本浏览器中。使用第三方服务需要单独连接账户。</small>
      {error && <p role="alert">{error}</p>}
      <button className="solid-button" onClick={() => toggle(detail)}>{directory.installed.includes(detail.id) ? '移除插件' : '添加到我的插件'}</button></div></Modal>}
  </>
}
