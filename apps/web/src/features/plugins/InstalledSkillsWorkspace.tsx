import { useCallback, useEffect, useId, useState, type KeyboardEvent } from 'react'
import { Box, RefreshCw } from 'lucide-react'
import type { ManagedSkillInstallation } from '@agent-server/protocol'
import { errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { useProjectRequest } from '../projects/queries'
import type { Plugin } from './catalog'
import { MarketHeader } from './MarketHeader'
import { SkillRow } from './SkillRow'
import { InstalledManagedSkillSources } from './SkillDetail'
import { managedSkillsApi } from './managed-skills-api'
import { notifyManagedSkillsChanged, useManagedSkillUpdates } from './managed-skill-events'
import { readSkillDirectory, skillCatalog, skillStorageKey, writeSkillDirectory, type Skill } from './skill-directory'

const tabs = ['个人', '系统'] as const
type Tab = typeof tabs[number]
interface InstalledEntry { key: string; skill: Skill; managed?: ManagedSkillInstallation; provided?: boolean }

export function InstalledSkillsWorkspace({ workspaceKey, plugins }: { workspaceKey: string; plugins: Plugin[] }) {
  const tabId = useId()
  const [tab, setTab] = useState<Tab>('个人')
  const [query, setQuery] = useState('')
  const [detailKey, setDetailKey] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [local, setLocal] = useState<string[]>([])
  const installations = useProjectRequest(managedSkillsApi.installations, '无法读取已安装技能。')
  const { reload } = installations
  useManagedSkillUpdates(workspaceKey, useCallback(change => {
    if (change.kind === 'directory') reload()
  }, [reload]))

  const reloadLocal = useCallback(() => {
    try { setLocal(readSkillDirectory(workspaceKey).installed) }
    catch { setError('无法读取浏览器中的技能记录。') }
  }, [workspaceKey])
  useEffect(() => {
    reloadLocal()
    function sync(event: StorageEvent) {
      if (event.key === null || event.key === skillStorageKey(workspaceKey)) reloadLocal()
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [workspaceKey, reloadLocal])

  const entries: InstalledEntry[] = [
    ...(installations.data?.items ?? []).map(managed => ({
      key: 'managed/' + managed.skill.id, skill: { ...managed.skill, scope: '个人' as const }, managed,
    })),
    ...skillCatalog.filter(item => local.includes(item.id)).map(skill => ({ key: 'catalog/' + skill.id, skill })),
    ...plugins.flatMap(plugin => plugin.skills.map(name => ({
      key: 'plugin/' + plugin.id + '/' + name, provided: true,
      skill: { id: plugin.id + '/' + name, name, summary: plugin.summary, scope: '系统' as const },
    }))),
  ]
  const term = query.trim().toLowerCase()
  const visible = entries.filter(({ skill }) => (skill.scope === '系统' ? '系统' : '个人') === tab &&
    [skill.name, skill.summary, skill.id].some(field => field.toLowerCase().includes(term)))
  const detail = entries.find(item => item.key === detailKey)

  async function remove(entry: InstalledEntry) {
    setBusy(true)
    setError('')
    try {
      if (entry.managed) {
        await managedSkillsApi.uninstall(entry.skill.id)
        notifyManagedSkillsChanged(workspaceKey)
      } else {
        const current = readSkillDirectory(workspaceKey)
        const installed = current.installed.filter(id => id !== entry.skill.id)
        writeSkillDirectory(workspaceKey, { ...current, installed })
        setLocal(installed)
      }
      setDetailKey(undefined)
    } catch (failure) { setError(errorText(failure, '无法卸载技能。')) }
    finally { setBusy(false) }
  }

  function changeTab(event: KeyboardEvent<HTMLDivElement>) {
    const next = event.key === 'Home' ? '个人' : event.key === 'End' ? '系统'
      : ['ArrowLeft', 'ArrowRight'].includes(event.key) ? tabs.find(item => item !== tab) : undefined
    if (!next) return
    event.preventDefault()
    setTab(next)
    document.getElementById(`${tabId}-tab-${next}`)?.focus()
  }

  return <div className="plugin-page">
    <MarketHeader title="已安装技能" icon={Box} searchLabel="搜索已安装技能" query={query} onSearch={setQuery}>
      <button type="button" className="icon-button market-action" aria-label="刷新技能" title="刷新技能"
        onClick={() => { setError(''); reloadLocal(); reload() }}><RefreshCw size={17} /></button>
    </MarketHeader>
    {(installations.error || (error && !detail)) && <p role="alert" className="skill-error">{installations.error || error}</p>}
    <section className="my-skills" aria-label="已安装">
      <div className="skill-tabs" role="tablist" aria-label="技能分类" onKeyDown={changeTab}>
        {tabs.map(item => <button key={item} id={`${tabId}-tab-${item}`} type="button" role="tab"
          aria-controls={`${tabId}-panel-${item}`} aria-selected={tab === item} tabIndex={tab === item ? 0 : -1}
          onClick={() => setTab(item)}>{item}</button>)}
      </div>
      {tabs.map(item => <div key={item} id={`${tabId}-panel-${item}`} role="tabpanel"
        aria-labelledby={`${tabId}-tab-${item}`} hidden={tab !== item} tabIndex={visible.length ? undefined : 0}>
        {tab === item && <>
          <div className="skills-grid">{visible.map(entry => <SkillRow key={entry.key} skill={entry.skill} installed
            version={entry.managed?.version} inspect={() => { setError(''); setDetailKey(entry.key) }} />)}</div>
          {!visible.length && !installations.error && <p className="skill-empty">{installations.loading ? '正在读取技能…'
            : term ? '没有匹配的已安装技能' : '暂无已安装技能'}</p>}
        </>}
      </div>)}
    </section>
    {detail && <Modal title={detail.skill.name} close={() => setDetailKey(undefined)}
      className={detail.managed ? 'installed-skill-dialog' : ''} dismissible={!busy}>
      <div className="plugin-detail">
        <p>{detail.skill.summary}</p>
        {detail.managed && <>
          <small>{detail.skill.id} · 已安装 v{detail.managed.version} · {detail.managed.source === 'mine' ? '我的技能' : 'AI Coding Skills'}</small>
          <InstalledManagedSkillSources installation={detail.managed} />
        </>}
        {error && <p role="alert" className="skill-error">{error}</p>}
        {!detail.provided && <div className="plugin-detail-actions">
          <button type="button" className="line-button" disabled={busy} onClick={() => void remove(detail)}>移除技能</button>
        </div>}
      </div>
    </Modal>}
  </div>
}
