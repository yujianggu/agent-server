import { useEffect, useId, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Box, Check, Plus, RefreshCw } from 'lucide-react'
import { Modal } from '../../app/Modal'
import { MarketHeader } from './MarketHeader'
import { createCustomSkill, readSkillDirectory, searchSkills, skillCatalog, skillInstructionLimit, skillStorageKey, writeSkillDirectory, type Skill, type SkillDirectory } from './skill-directory'
import type { Plugin } from './catalog'
import skillIcon from './skill-icon.png'
import browserIcon from './browser-skill-icon.png'
import './skills.css'

const mySkillTabs = ['个人', '系统'] as const

function SkillRow({ skill, inspect, installed }: { skill: Skill; inspect: () => void; installed: boolean }) {
  return <div className="skill-row">
    <button type="button" className="skill-description" onClick={inspect}>
      <img alt="" src={skill.id === 'playwright' ? browserIcon : skillIcon} />
      <span><strong>{skill.name}</strong><small>{skill.summary}</small></span>
    </button>
    {installed && <Check size={18} aria-label="已安装" className="skill-check" />}
  </div>
}

export function SkillsWorkspace({ workspaceKey, plugins, developing }: {
  workspaceKey: string; plugins: Plugin[]; developing: boolean
}) {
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
  const [editor, setEditor] = useState<{ initial?: Skill }>()
  const [detailId, setDetailId] = useState<string>()
  const provided: Skill[] = plugins.flatMap(plugin => plugin.skills.map(name => ({
    id: plugin.id + '/' + name, name, summary: plugin.summary, scope: '系统' as const,
  })))
  const all = [...skillCatalog, ...directory.custom, ...provided]
  const installed = new Set([...directory.installed, ...provided.map(skill => skill.id)])
  const detail = all.find(skill => skill.id === detailId)
  const detailInstalled = !!detailId && installed.has(detailId)
  const visible = searchSkills(developing ? directory.custom : all.filter(skill =>
    installed.has(skill.id) && (skill.scope === '系统' ? '系统' : '个人') === tab), query)

  function reload() {
    try { setDirectory(readSkillDirectory(workspaceKey)); setError(''); setMessage('已刷新技能列表') }
    catch { setError('无法读取本地技能记录，请重试。') }
  }
  useEffect(() => {
    function synchronize(event: StorageEvent) {
      if (event.storageArea !== localStorage || (event.key !== null && event.key !== skillStorageKey(workspaceKey))) return
      try { setDirectory(readSkillDirectory(workspaceKey)); setError('') }
      catch { setError('无法读取本地技能记录，请重试。') }
    }
    window.addEventListener('storage', synchronize)
    return () => window.removeEventListener('storage', synchronize)
  }, [workspaceKey])

  function save(update: (current: SkillDirectory) => SkillDirectory, notice: string) {
    try {
      const next = update(readSkillDirectory(workspaceKey))
      writeSkillDirectory(workspaceKey, next)
      setDirectory(next)
      setError('')
      setMessage(notice)
    } catch {
      throw new Error('技能记录保存失败，请检查浏览器存储权限。')
    }
  }

  function setInstalled(skill: Skill, install: boolean) {
    try {
      save(current => ({ ...current, installed: install ? [...new Set([...current.installed, skill.id])]
        : current.installed.filter(id => id !== skill.id) }), skill.name + (install ? ' 已安装' : ' 已移除'))
      setDetailId(undefined)
    } catch (failure) { setError(failure instanceof Error ? failure.message : '技能记录保存失败，请重试。') }
  }

  function saveSkill(skill: Skill) {
    save(current => {
      const exists = current.custom.some(existing => existing.id === skill.id)
      return { ...current, custom: exists ? current.custom.map(existing => existing.id === skill.id ? skill : existing)
        : [...current.custom, skill] }
    }, skill.name + ' 已保存')
    setEditor(undefined)
    setQuery('')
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

  const grid = <>
    <div className="skills-grid">{visible.map(skill => <SkillRow key={skill.id} skill={skill}
      inspect={() => setDetailId(skill.id)} installed={installed.has(skill.id)} />)}</div>
    {!visible.length && <p className="skill-empty">{developing
      ? (query.trim() ? '没有匹配的技能' : '还没有开发中的技能')
      : (query.trim() ? '没有匹配的已安装技能' : '暂无已安装技能')}</p>}
  </>

  return <div className="plugin-page">
    <MarketHeader title={developing ? '开发技能' : '已安装技能'} icon={Box}
      searchLabel={developing ? '搜索开发中的技能' : '搜索已安装技能'} query={query} onSearch={setQuery}>
      {developing ? <button type="button" className="plugin-add-trigger" onClick={() => setEditor({})}>
        <Plus size={17} aria-hidden="true" />创建技能
      </button> : <button type="button" className="icon-button market-action" aria-label="刷新技能" title="刷新技能"
        onClick={reload}><RefreshCw size={17} /></button>}
    </MarketHeader>
    {error && <p role="alert" className="skill-error">{error}</p>}
    <span className="skill-live" role="status">{message}</span>
    {developing ? grid : <section className="my-skills" aria-label="已安装">
      <div className="skill-tabs" role="tablist" aria-label="技能分类" onKeyDown={moveMySkillTab}>
        {mySkillTabs.map(item => <button key={item} id={`${myTabsId}-tab-${item}`} type="button" role="tab"
          aria-controls={`${myTabsId}-panel-${item}`} aria-selected={tab === item} tabIndex={tab === item ? 0 : -1}
          onClick={() => setTab(item)}>{item}</button>)}
      </div>
      {mySkillTabs.map(item => <div key={item} id={`${myTabsId}-panel-${item}`} role="tabpanel"
        aria-labelledby={`${myTabsId}-tab-${item}`} hidden={tab !== item} tabIndex={visible.length ? undefined : 0}>
        {tab === item && grid}
      </div>)}
    </section>}
    {editor && <SkillEditor initial={editor.initial} close={() => setEditor(undefined)} onSave={saveSkill} />}
    {detail && <Modal title={detail.name} close={() => setDetailId(undefined)}><div className="plugin-detail">
      <p>{detail.summary}</p>
      {detail.instructions && <section aria-label="技能指令">
        <h3>技能指令</h3><p className="skill-instructions">{detail.instructions}</p>
      </section>}
      <small>{detailInstalled ? '已安装' : '未安装'} · 个人目录记录保存在此浏览器。</small>
      {error && <p role="alert">{error}</p>}
      <div className="plugin-detail-actions">
        {developing && <button type="button" className="line-button" onClick={() => {
          setDetailId(undefined)
          setEditor({ initial: detail })
        }}>编辑技能</button>}
        {!provided.some(skill => skill.id === detail.id) && <button type="button" className="solid-button"
          onClick={() => setInstalled(detail, !detailInstalled)}>{detailInstalled ? '移除技能' : '安装技能'}</button>}
      </div>
    </div></Modal>}
  </div>
}

function SkillEditor({ initial, close, onSave }: {
  initial?: Skill; close: () => void; onSave: (skill: Skill) => void
}) {
  const [error, setError] = useState('')

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    try {
      onSave(createCustomSkill(String(data.get('name') ?? ''), String(data.get('summary') ?? ''),
        String(data.get('instructions') ?? ''), initial?.id))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存失败，请重试。')
    }
  }

  return <Modal title={initial ? '编辑技能' : '创建技能'} close={close}>
    <form className="plugin-add-form" onSubmit={submit}>
      <label>技能名称<input name="name" defaultValue={initial?.name} required maxLength={80} /></label>
      <label>技能说明<textarea name="summary" defaultValue={initial?.summary} required maxLength={500} rows={3} /></label>
      <label>技能指令<textarea name="instructions" defaultValue={initial?.instructions} maxLength={skillInstructionLimit} rows={8} /></label>
      {error && <p role="alert">{error}</p>}
      <footer className="modal-footer">
        <button type="button" onClick={close}>取消</button>
        <button type="submit" className="solid-button">保存技能</button>
      </footer>
    </form>
  </Modal>
}
