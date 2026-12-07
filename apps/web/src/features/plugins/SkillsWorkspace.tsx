import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Box, Check, ChevronDown, Plus, RefreshCw } from 'lucide-react'
import { Modal } from '../../app/Modal'
import { MarketHeader } from './MarketHeader'
import { createCustomSkill, readSkillDirectory, searchSkills, skillCatalog, skillStorageKey, writeSkillDirectory, type Skill } from './skill-directory'
import type { Plugin } from './catalog'
import skillIcon from './skill-icon.png'
import browserIcon from './browser-skill-icon.png'
import './skills.css'

const mySkillTabs = ['个人', '系统'] as const

function SkillRow({ skill, inspect }: { skill: Skill; inspect: () => void }) {
  return <div className="skill-row">
    <button type="button" className="skill-description" onClick={inspect}>
      <img alt="" src={skill.id === 'playwright' ? browserIcon : skillIcon} />
      <span><strong>{skill.name}</strong><small>{skill.summary}</small></span>
    </button>
    <Check size={18} aria-label="已安装" className="skill-check" />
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
  const [tab, setTab] = useState<typeof mySkillTabs[number]>('个人')
  const myTabsId = useId()
  const [creating, setCreating] = useState(false)
  const [detail, setDetail] = useState<Skill>()
  const [formError, setFormError] = useState('')
  const add = useRef<HTMLDetailsElement>(null)
  const provided = plugins.flatMap(plugin => plugin.skills.map(name => ({
    id: plugin.id + '/' + name, name, summary: plugin.summary, scope: '系统' as const,
  })))
  const all = [...skillCatalog, ...directory.custom, ...provided]
  const installed = new Set([...directory.installed, ...provided.map(skill => skill.id)])
  const visible = searchSkills(all, query)
    .filter(skill => installed.has(skill.id) && (skill.scope === '系统' ? '系统' : '个人') === tab)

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
      setCreating(false)
      setQuery('')
      setTab('个人')
    } catch (failure) { setFormError(failure instanceof Error ? failure.message : '保存失败，请重试。') }
  }
  function moveMySkillTab(event: KeyboardEvent<HTMLDivElement>) {
    let next: typeof mySkillTabs[number]
    switch (event.key) {
      case 'Home': next = '个人'; break
      case 'End': next = '系统'; break
      case 'ArrowLeft':
      case 'ArrowRight': next = tab === '个人' ? '系统' : '个人'; break
      default: return
    }
    event.preventDefault()
    setTab(next)
    document.getElementById(`${myTabsId}-tab-${next}`)?.focus()
  }

  const installedGrid = <>
    <div className="skills-grid">{visible.map(skill => <SkillRow key={skill.id} skill={skill} inspect={() => setDetail(skill)} />)}</div>
    {!visible.length && <p className="skill-empty">{query.trim() ? '没有匹配的已安装技能' : '暂无已安装技能'}</p>}
  </>

  return <div className="plugin-page">
    <MarketHeader title="我的技能" icon={Box} searchLabel="搜索已安装技能" query={query} onSearch={setQuery}>
      <button type="button" className="icon-button market-action" aria-label="刷新技能" title="刷新技能"
        onClick={reload}><RefreshCw size={17} /></button>
      <details ref={add} className="plugin-add" onKeyDown={e => {
        if (e.key === 'Escape' && add.current) { add.current.open = false; add.current.querySelector('summary')?.focus() }
      }}>
        <summary className="plugin-add-trigger"><Plus size={17} aria-hidden="true" />添加<ChevronDown size={14} aria-hidden="true" /></summary>
        <div className="plugin-add-menu"><button type="button" onClick={() => {
          if (add.current) add.current.open = false
          setFormError(''); setCreating(true)
        }}>创建个人技能</button></div>
      </details>
    </MarketHeader>
    {error && <p role="alert" className="skill-error">{error}</p>}
    <span className="skill-live" role="status">{message}</span>
    <section className="my-skills" aria-label="已安装">
      <div className="skill-tabs" role="tablist" aria-label="技能分类" onKeyDown={moveMySkillTab}>
        {mySkillTabs.map(item => <button key={item} id={`${myTabsId}-tab-${item}`} type="button" role="tab"
          aria-controls={`${myTabsId}-panel-${item}`} aria-selected={tab === item} tabIndex={tab === item ? 0 : -1}
          onClick={() => setTab(item)}>{item}</button>)}
      </div>
      {mySkillTabs.map(item => <div key={item} id={`${myTabsId}-panel-${item}`} role="tabpanel"
        aria-labelledby={`${myTabsId}-tab-${item}`} hidden={tab !== item} tabIndex={visible.length ? undefined : 0}>
        {tab === item && installedGrid}
      </div>)}
    </section>
    {creating && <Modal title="创建个人技能" close={() => setCreating(false)}>
      <form className="plugin-add-form" onSubmit={create}><label>技能名称<input name="name" required maxLength={80} /></label>
        <label>技能说明<textarea name="summary" required maxLength={500} rows={3} /></label>
        {formError && <p role="alert">{formError}</p>}<footer className="modal-footer"><button type="button" onClick={() => setCreating(false)}>取消</button>
          <button type="submit" className="solid-button">保存技能</button></footer></form>
    </Modal>}
    {detail && <Modal title={detail.name} close={() => setDetail(undefined)}><div className="plugin-detail">
      <p>{detail.summary}</p><small>{detail.scope} · {installed.has(detail.id) ? '已安装' : '可安装'}</small>
      {error && <p role="alert">{error}</p>}
      {!provided.some(skill => skill.id === detail.id) && <button type="button" className="solid-button" onClick={() => toggle(detail)}>{installed.has(detail.id) ? '移除技能' : '安装技能'}</button>}
    </div></Modal>}
  </div>
}
