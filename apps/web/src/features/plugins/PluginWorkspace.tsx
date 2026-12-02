import { useEffect, useRef, useState } from 'react'
import { AtSign, Box, ChevronRight, Ellipsis, PanelLeftClose, PanelLeftOpen, Plus, Puzzle, Search, Settings, X } from 'lucide-react'
import { Modal } from '../../app/Modal'
import { catalog, searchPlugins, type Plugin } from './catalog'
import { customPlugin, readDirectory, type CustomPlugin, type Directory } from './local-directory'
import { PluginAdd } from './PluginAdd'
import './plugins.css'
import { SkillsWorkspace } from './SkillsWorkspace'

const logos = import.meta.glob<string>('./icons/*.png', { eager: true, import: 'default' })
const groups = ['热门', '新品推荐', '小型企业'] as const

function Logo({ plugin }: { plugin: Plugin }) {
  const src = logos['./icons/' + plugin.id + '.png']
  return <span className={'plugin-logo plugin-logo-' + plugin.id} aria-hidden="true">
    {src ? <img src={src} alt="" /> : <Puzzle size={20} />}
  </span>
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
  const [kind, setKind] = useState<'插件' | '技能'>('插件')
  const [query, setQuery] = useState('')
  const [sideQuery, setSideQuery] = useState('')
  const [sideSearch, setSideSearch] = useState(false)
  const [group, setGroup] = useState('')
  const [detail, setDetail] = useState<CustomPlugin>()
  const [settings, setSettings] = useState(false)
  const restore = useRef<HTMLButtonElement>(null)
  const entries = [...catalog, ...directory.custom]
  const installed = directory.installed.flatMap(id => entries.filter(entry => entry.id === id))
  const results = searchPlugins(entries, query)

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

  function changeKind(next: typeof kind) {
    setKind(next)
    setGroup('')
    setQuery('')
    if (window.matchMedia('(max-width: 760px)').matches) setSidebarOpen(false)
  }
  function closeSide() {
    setSidebarOpen(false)
    requestAnimationFrame(() => restore.current?.focus())
  }

  return <>
    <aside className="sidebar plugin-side" aria-label="自定义">
      <header><h2>自定义</h2><button className="icon-button" aria-label="搜索已安装插件" aria-expanded={sideSearch}
        onClick={() => { setSideSearch(!sideSearch); setSideQuery('') }}><Search size={18} /></button>
        <button className="icon-button" aria-label="收起二级菜单" onClick={closeSide}><PanelLeftClose size={18} /></button></header>
      <div className="sidebar-scroll">
        {sideSearch && <input autoFocus type="search" className="plugin-side-query" aria-label="筛选已安装插件" placeholder="搜索已安装的插件" value={sideQuery} onChange={e => setSideQuery(e.target.value)} />}
        {(['插件', '技能'] as const).map(item => <button key={item} className="sidebar-item" aria-current={kind === item ? 'page' : undefined} onClick={() => changeKind(item)}>
          {item === '插件' ? <AtSign size={18} /> : <Box size={18} />}{item}</button>)}
        <h3>已安装</h3>
        {searchPlugins(installed, sideQuery).map(plugin => <button key={plugin.id} className="sidebar-item" onClick={() => setDetail(plugin)}><Logo plugin={plugin} />{plugin.name}</button>)}
        {!searchPlugins(installed, sideQuery).length && <p className="sidebar-empty">{sideQuery ? '没有匹配的插件' : '还没有已安装的插件'}</p>}
      </div>
    </aside>
    {sidebarOpen && <button className="mobile-backdrop" aria-label="关闭二级菜单" onClick={closeSide} />}
    <main className="workspace-main plugin-main">
      {!sidebarOpen && <button className="icon-button plugin-restore" ref={restore} aria-label="展开二级菜单" onClick={() => setSidebarOpen(true)}><PanelLeftOpen size={19} /></button>}
      {kind === '技能' ? <SkillsWorkspace workspaceKey={workspaceKey} plugins={installed} /> : <div className="plugin-page">
        <header className="plugin-head"><div><h1>插件</h1><p>连接插件，让工作区在你的各类工具中协同工作</p></div>
          <div className="plugin-tools"><label><Search size={18} /><input type="search" aria-label={'搜索' + kind} placeholder={'搜索' + kind} value={query} onChange={e => setQuery(e.target.value)} /></label>
          <button className="icon-button" title="插件设置" aria-label="插件设置" onClick={() => setSettings(true)}><Settings size={19} /></button>
          <PluginAdd onAdd={entry => {
            const plugin = customPlugin(entry, 'custom-' + crypto.randomUUID())
            if (!save(current => ({ custom: [...current.custom, plugin], installed: [...current.installed, plugin.id] }))) {
              throw new Error('插件保存失败，请检查浏览器存储权限后重试。')
            }
            setDetail(plugin)
          }} /></div>
        </header>
        <div className="plugin-scope">公开</div>
        {error && <p role="alert">{error}</p>}
          {group && <button className="plugin-reset" onClick={() => setGroup('')}>全部分类 <X size={14} /></button>}
          {groups.filter(name => !group || group === name).map(name => {
            const items = results.filter(plugin => plugin.group === name)
            return items.length > 0 && <section className="plugin-section" key={name}>
              <h2><button onClick={() => setGroup(group ? '' : name)}>{name}<ChevronRight size={15} /></button></h2>
              <div className="plugin-grid">{items.map(plugin => <div className="plugin-row" key={plugin.id}>
                <button className="plugin-info" onClick={() => setDetail(plugin)}><Logo plugin={plugin} /><span><strong>{plugin.name}</strong><small>{plugin.summary}</small></span></button>
                <button className="icon-button plugin-action" aria-label={(directory.installed.includes(plugin.id) ? '管理 ' : '添加 ') + plugin.name} onClick={() => setDetail(plugin)}>
                  {directory.installed.includes(plugin.id) ? <Ellipsis size={19} /> : <Plus size={21} />}</button>
              </div>)}</div></section>
          })}
          {!results.some(plugin => !group || plugin.group === group) && <p className="plugin-empty">没有找到匹配的插件</p>}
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
