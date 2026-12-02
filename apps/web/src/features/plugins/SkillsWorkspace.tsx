import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, ChevronDown, RefreshCw, Search, Settings } from 'lucide-react'
import { Modal } from '../../app/Modal'
import { createCustomSkill, readSkillDirectory, searchSkills, skillCatalog, skillStorageKey, skillTabs, writeSkillDirectory, type Skill } from './skill-directory'
import type { Plugin } from './catalog'
import skillIcon from './skill-icon.png'
import browserIcon from './browser-skill-icon.png'
import './skills.css'

function SkillRow({ skill, installed, inspect, install }: {
  skill: Skill; installed: boolean; inspect: () => void; install: () => void
}) {
  return <div className="skill-row">
    <button type="button" className="skill-description" onClick={inspect}>
      <img alt="" src={skill.id === 'playwright' ? browserIcon : skillIcon} />
      <span><strong>{skill.name}</strong><small>{skill.summary}</small></span>
    </button>
    {installed ? <Check size={18} aria-label="已安装" className="skill-check" />
      : <button type="button" className="skill-install" onClick={install}>安装技能</button>}
  </div>
}

export function SkillsWorkspace({ workspaceKey, plugins }: { workspaceKey: string; plugins: Plugin[] }) {
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [directory, setDirectory] = useState(() => {
    try { return readSkillDirectory(workspaceKey) } catch {
      setError('无法读取本地技能记录，请检查浏览器存储后刷新。')
      return { installed: [] as string[], custom: [] as Skill[] }
    }
  })
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<Skill['scope']>('推荐')
  const [expanded, setExpanded] = useState(false)
  const [panel, setPanel] = useState<'settings' | 'create'>()
  const [detail, setDetail] = useState<Skill>()
  const [formError, setFormError] = useState('')
  const add = useRef<HTMLDetailsElement>(null)
  const recommendedButton = useRef<HTMLButtonElement>(null)
  const provided = plugins.flatMap(plugin => plugin.skills.map(name => ({
    id: plugin.id + '/' + name, name, summary: plugin.summary, scope: '系统' as const,
  })))
  const all = [...skillCatalog, ...directory.custom, ...provided]
  const installed = new Set([...directory.installed, ...provided.map(skill => skill.id)])
  const matches = searchSkills(all, query)
  const installedMatches = matches.filter(skill => installed.has(skill.id))
  const visible = expanded || query.trim() ? installedMatches : installedMatches.slice(0, 6)
  const more = installedMatches.slice(6)
  const collection = matches.filter(skill => skill.scope === tab)

  function reload() {
    try { setDirectory(readSkillDirectory(workspaceKey)); setError(''); setMessage('已刷新技能列表') }
    catch { setError('无法读取本地技能记录，请重试。') }
  }
  useEffect(() => {
    const closeMenu = (event: PointerEvent) => {
      if (add.current && !add.current.contains(event.target as Node)) add.current.open = false
    }
    function synchronize(event: StorageEvent) {
      if (event.storageArea !== localStorage || (event.key !== null && event.key !== skillStorageKey(workspaceKey))) return
      try { setDirectory(readSkillDirectory(workspaceKey)); setError('') }
      catch { setError('无法读取本地技能记录，请重试。') }
    }
    document.addEventListener('pointerdown', closeMenu)
    window.addEventListener('storage', synchronize)
    return () => {
      document.removeEventListener('pointerdown', closeMenu)
      window.removeEventListener('storage', synchronize)
    }
  }, [workspaceKey])

  function update(skill: Skill, action: 'create' | 'install' | 'remove') {
    const current = readSkillDirectory(workspaceKey)
    const next = {
      custom: action === 'create' ? [...current.custom, skill] : current.custom,
      installed: action === 'remove' ? current.installed.filter(id => id !== skill.id) : [...new Set([...current.installed, skill.id])],
    }
    writeSkillDirectory(workspaceKey, next)
    setDirectory(next)
    setError('')
    setMessage(skill.name + (action === 'remove' ? ' 已移除' : ' 已安装'))
  }
  function toggle(skill: Skill) {
    try { update(skill, installed.has(skill.id) ? 'remove' : 'install'); setDetail(undefined) }
    catch { setError('技能记录保存失败，请检查浏览器存储权限。') }
  }
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    try {
      const skill = createCustomSkill(String(data.get('name') ?? ''), String(data.get('summary') ?? ''))
      update(skill, 'create')
      setPanel(undefined)
      setQuery('')
      setTab('个人')
    } catch (failure) { setFormError(failure instanceof Error ? failure.message : '保存失败，请重试。') }
  }
  function row(skill: Skill) {
    return <SkillRow key={skill.id} skill={skill} installed={installed.has(skill.id)} inspect={() => setDetail(skill)} install={() => toggle(skill)} />
  }
  return <div className="plugin-page skills-page">
    <header className="plugin-head skills-head"><div><h1>技能</h1><p>通过任务专用技能扩展 Codex</p></div>
      <div className="plugin-tools skills-tools">
        <label><Search size={16} /><input type="search" aria-label="搜索技能" placeholder="搜索技能" value={query} onChange={e => setQuery(e.target.value)} /></label>
        <button type="button" className="icon-button" aria-label="刷新技能" title="刷新技能" onClick={reload}><RefreshCw size={16} /></button>
        <button type="button" className="icon-button" aria-label="技能设置" title="技能设置" onClick={() => setPanel('settings')}><Settings size={16} /></button>
        <details ref={add} className="plugin-add" onKeyDown={e => {
          if (e.key === 'Escape' && add.current) { add.current.open = false; add.current.querySelector('summary')?.focus() }
        }}><summary className="plugin-add-trigger">添加<ChevronDown size={14} /></summary>
          <div className="plugin-add-menu"><button type="button" onClick={() => {
            if (add.current) add.current.open = false
            setFormError(''); setPanel('create')
          }}>创建个人技能</button><button type="button" onClick={() => {
            if (add.current) add.current.open = false
            setQuery(''); setTab('推荐'); recommendedButton.current?.focus()
          }}>浏览推荐技能</button></div>
        </details>
      </div>
    </header>
    {error && <p role="alert" className="skill-error">{error}</p>}
    <span className="skill-live" role="status">{message}</span>
    <section className="skill-installed" aria-labelledby="installed-skills-heading">
      <h2 id="installed-skills-heading">已安装</h2>
      <div className="skills-grid">{visible.map(row)}</div>
      {!visible.length && <p className="skill-empty">{query ? '没有匹配的已安装技能' : '暂无已安装技能'}</p>}
      {more.length > 0 && !query.trim() && <button type="button" className="skill-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起已安装技能' : '查看 ' + more.slice(0, 2).map(skill => skill.name).join(', ') + (more.length > 2 ? '，另有 ' + (more.length - 2) + ' 项' : '')}
      </button>}
    </section>
    <section aria-label="浏览技能" className="skills-browse">
      <div className="skill-tabs" role="group" aria-label="技能来源">{skillTabs.map(item =>
        <button key={item} ref={item === '推荐' ? recommendedButton : undefined} type="button" aria-pressed={tab === item} onClick={() => setTab(item)}>{item}</button>)}</div>
      <div className="skills-grid">{collection.map(row)}</div>
      {!collection.length && <p className="skill-empty">{query ? '没有匹配的技能' : '此分类暂无技能'}</p>}
    </section>
    {panel === 'settings' && <Modal title="技能设置" close={() => setPanel(undefined)}>
      <label className="skill-setting"><input type="checkbox" checked={expanded} onChange={e => setExpanded(e.target.checked)} />展开全部已安装技能</label>
      <p className="skill-note">技能安装记录保存在当前浏览器的工作区中。</p>
    </Modal>}
    {panel === 'create' && <Modal title="创建个人技能" close={() => setPanel(undefined)}>
      <form className="plugin-add-form" onSubmit={create}><label>技能名称<input name="name" required maxLength={80} /></label>
        <label>技能说明<textarea name="summary" required maxLength={500} rows={3} /></label>
        {formError && <p role="alert">{formError}</p>}<footer className="modal-footer"><button type="button" onClick={() => setPanel(undefined)}>取消</button>
          <button type="submit" className="solid-button">保存技能</button></footer></form>
    </Modal>}
    {detail && <Modal title={detail.name} close={() => setDetail(undefined)}><div className="plugin-detail">
      <p>{detail.summary}</p><small>{detail.scope} · {installed.has(detail.id) ? '已安装' : '可安装'}</small>
      {error && <p role="alert">{error}</p>}
      {!provided.some(skill => skill.id === detail.id) && <button type="button" className="solid-button" onClick={() => toggle(detail)}>{installed.has(detail.id) ? '移除技能' : '安装技能'}</button>}
    </div></Modal>}
  </div>
}
