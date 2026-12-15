import { useCallback, useEffect, useState } from 'react'
import { Box, RefreshCw } from 'lucide-react'
import type { ManagedSkill, ManagedSkillInstallation, RepositorySkillInstallation } from '@agent-server/protocol'
import { api, ApiError, currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'
import type { Plugin } from './catalog'
import { MarketHeader } from './MarketHeader'
import { InstalledRepositorySources, useRepositorySkillInstallations } from './RepositorySkillInstallation'
import { RepositoryDownload } from './RepositorySkillPreview'
import { marketApi } from './market-api'
import { SkillCard } from './SkillCard'
import { useSkillReplacement } from './SkillReplacement'
import { SkillTabs } from './SkillTabs'
import { InstalledManagedSkillSources } from './SkillDetail'
import { managedSkillsApi } from './managed-skills-api'
import { notifyManagedSkillsChanged, useManagedSkillUpdates } from './managed-skill-events'
import { readSkillDirectory, skillCatalog, skillStorageKey, writeSkillDirectory } from './skill-directory'

const scopeLabels = { all: '全部', user: '个人', project: '项目', system: '系统' } as const
type Scope = keyof typeof scopeLabels
const scopeOptions = (Object.keys(scopeLabels) as Scope[]).map(value => ({ value, label: scopeLabels[value] }))

interface InstalledEntry {
  key: string
  scope: Exclude<Scope, 'all'>
  skill: ManagedSkill
  managed?: ManagedSkillInstallation
  repository?: RepositorySkillInstallation
  projectName?: string
  provided?: 'system' | 'plugin'
}

function availableUpdate(row: RepositorySkillInstallation) {
  return row.latestVersion && row.latestVersion > (row.version ?? 0) ? row.latestVersion : undefined
}

function groupByProject(entries: InstalledEntry[]) {
  const groups = new Map<string, { name: string; entries: InstalledEntry[] }>()
  for (const entry of entries) {
    const id = entry.managed?.projectId ?? entry.repository?.projectId
    if (!id) continue
    const group = groups.get(id)
    if (group) group.entries.push(entry)
    else groups.set(id, { name: entry.projectName || id, entries: [entry] })
  }
  return groups
}

export function InstalledSkillsWorkspace({ workspaceKey, plugins }: { workspaceKey: string; plugins: Plugin[] }) {
  const [scope, setScope] = useState<Scope>('all')
  const [query, setQuery] = useState('')
  const [detailKey, setDetailKey] = useState<string>()
  const [busy, setBusy] = useState<'refresh' | 'remove'>()
  const [refreshResult, setRefreshResult] = useState<{ key: string; previousCommit: string; row: RepositorySkillInstallation }>()
  const [error, setError] = useState('')
  const [local, setLocal] = useState<string[]>([])
  const personal = useProjectRequest(managedSkillsApi.installations, '无法读取个人安装的技能。')
  const projects = useProjectRequest(managedSkillsApi.projectInstallations, '无法读取项目安装的技能。')
  const system = useProjectRequest(managedSkillsApi.systemInstallations, '无法读取系统预装技能。')
  const repository = useRepositorySkillInstallations(workspaceKey)
  const replacement = useSkillReplacement()
  const reloadPersonal = personal.reload
  const reloadProjects = projects.reload
  useManagedSkillUpdates(workspaceKey, useCallback(change => {
    if (change.kind === 'directory') { reloadPersonal(); reloadProjects() }
  }, [reloadPersonal, reloadProjects]))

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
    ...[...(repository.personal.data?.items ?? []), ...(repository.projects.data?.items ?? [])].map(installation => ({
      key: 'repository/' + (installation.projectId ?? 'user') + '/' + installation.itemId,
      scope: installation.projectId ? 'project' as const : 'user' as const,
      projectName: installation.projectName, repository: installation,
      skill: { id: installation.itemId, name: installation.title, summary: installation.summary, authorName: installation.authorName ?? undefined },
    })),
    ...(personal.data?.items ?? []).map(managed => ({
      key: 'user/' + managed.skill.id, scope: 'user' as const, skill: managed.skill, managed,
    })),
    ...skillCatalog.filter(skill => local.includes(skill.id)).map(skill => ({
      key: 'catalog/' + skill.id, scope: 'user' as const, skill,
    })),
    ...(projects.data?.items ?? []).map(managed => ({
      key: 'project/' + managed.projectId + '/' + managed.skill.id, scope: 'project' as const,
      skill: managed.skill, managed, projectName: managed.projectName,
    })),
    ...(system.data?.items ?? []).map(({ skill }) => ({
      key: 'system/' + skill.id, scope: 'system' as const, skill, provided: 'system' as const,
    })),
    ...plugins.flatMap(plugin => plugin.skills.map(name => ({
      key: 'plugin/' + plugin.id + '/' + name, scope: 'system' as const, provided: 'plugin' as const,
      skill: { id: plugin.id + '/' + name, name, summary: plugin.summary },
    }))),
  ]
  const term = query.trim().toLowerCase()
  const visible = entries.filter(entry => {
    if (scope !== 'all' && entry.scope !== scope) return false
    return [entry.skill.name, entry.skill.summary, entry.skill.id, entry.projectName, entry.repository?.sourceName, scopeLabels[entry.scope], entry.scope]
      .some(field => field?.toLowerCase().includes(term))
  })
  const detail = entries.find(item => item.key === detailKey)
  const detailProjectId = detail?.managed?.projectId ?? detail?.repository?.projectId
  const projectRoles = useProjectRequest(api.projects, '无法读取项目权限。', 0, !!detailProjectId)
  const canManage = !detailProjectId || projectRoles.data?.some(row => row.id === detailProjectId && row.role === 'owner')
  const refreshed = refreshResult?.key === detailKey ? refreshResult : undefined
  const installedRepository = refreshed && detail?.repository?.commit === refreshed.previousCommit ? refreshed.row : detail?.repository
  const requests = [['user', personal, 'user'], ['project', projects, 'project'], ['system', system, 'system'],
    ['user', repository.personal, 'repository-user'], ['project', repository.projects, 'repository-project']] as const
  const activeRequests = requests.filter(([owner]) => scope === 'all' || owner === scope)

  function selectScope(next: Scope) {
    setScope(next)
    setError('')
  }

  async function refresh(entry: InstalledEntry, installation: RepositorySkillInstallation) {
    if (busy) return
    const session = currentSessionRevision()
    setBusy('refresh')
    setError('')
    setRefreshResult(undefined)
    try {
      const row = await replacement.run({ name: installation.title, projectId: installation.projectId },
        token => marketApi.refresh(installation.itemId, installation.projectId, token))
      if (!row || session !== currentSessionRevision()) return
      setRefreshResult({ key: entry.key, previousCommit: installation.commit, row })
      notifyManagedSkillsChanged(workspaceKey)
    } catch (failure) {
      if (session === currentSessionRevision()) setError(errorText(failure, '无法更新到最新市场版本。'))
    } finally {
      setBusy(undefined)
    }
  }

  async function remove(entry: InstalledEntry) {
    if (entry.provided || busy) return
    setBusy('remove')
    setError('')
    try {
      if (entry.repository) {
        await marketApi.uninstall(entry.repository.itemId, entry.repository.projectId)
        notifyManagedSkillsChanged(workspaceKey)
      } else if (entry.managed) {
        await managedSkillsApi.uninstall(entry.skill.id, entry.managed, entry.managed.projectId)
        notifyManagedSkillsChanged(workspaceKey)
      } else {
        const current = readSkillDirectory(workspaceKey)
        const installed = current.installed.filter(id => id !== entry.skill.id)
        writeSkillDirectory(workspaceKey, { ...current, installed })
        setLocal(installed)
      }
      setDetailKey(undefined)
    } catch (failure) {
      setError(errorText(failure, '无法卸载技能。'))
      if (entry.managed && failure instanceof ApiError && failure.code === 'MARKET_INSTALLATION_CHANGED') notifyManagedSkillsChanged(workspaceKey)
    }
    finally { setBusy(undefined) }
  }

  function renderCard(entry: InstalledEntry) {
    return <SkillCard key={entry.key} skill={entry.skill}
      meta={entry.repository && <span>{entry.repository.sourceName}</span>}
      labels={<>
        {scope !== 'project' && <li>{entry.projectName ? '项目 · ' + entry.projectName : entry.provided === 'system' ? '系统预装' : scopeLabels[entry.scope]}</li>}
        {entry.managed && <li>已安装 v{entry.managed.version}</li>}
        {entry.repository && <li>{entry.repository.version ? '已安装 v' + entry.repository.version : '已安装旧版'}</li>}
        {entry.repository && availableUpdate(entry.repository) && <li className="market-card-category">可更新至 v{entry.repository.latestVersion}</li>}
      </>}
      inspect={() => { setError(''); setRefreshResult(undefined); setDetailKey(entry.key) }} />
  }

  return <div className="plugin-page installed-skills-page">
    <MarketHeader title="已安装技能" icon={Box} searchLabel="搜索已安装技能" query={query} onSearch={setQuery}>
      <label className="skill-scope-filter">
        <select aria-label="安装归属" value={scope} onChange={event => selectScope(event.currentTarget.value as Scope)}>
          {scopeOptions.map(({ value, label }) => <option key={value} value={value}>{value === 'all' ? '全部归属' : label}</option>)}
        </select>
      </label>
      <button type="button" className="icon-button market-action" aria-label="刷新技能" title="刷新技能"
        onClick={() => {
          setError('')
          if (scope === 'all' || scope === 'user') reloadLocal()
          activeRequests.forEach(([, request]) => request.reload())
        }}><RefreshCw size={17} /></button>
    </MarketHeader>
    <section aria-label="已安装">
      <SkillTabs label="安装归属" options={scopeOptions} value={scope} onChange={selectScope}>
        {activeRequests.map(([owner, request, key]) => <ProjectStatus key={key} error={request.error && scopeLabels[owner] + ' · ' + request.error}
          reload={request.reload} loading={false} label="" />)}
        {error && !detail && <p role="alert" className="skill-error">{error}</p>}
        {scope === 'project' ? Array.from(groupByProject(visible), ([id, group]) =>
          <details key={id} className="installed-skill-project" open>
            <summary>{group.name}</summary>
            <div className="market-card-grid">{group.entries.map(renderCard)}</div>
          </details>)
          : <div className="market-card-grid">{visible.map(renderCard)}</div>}
        {!visible.length && !activeRequests.some(([, request]) => request.error) && <p className="skill-empty">{
          activeRequests.some(([, request]) => request.loading) ? '正在读取技能…' : term ? '没有匹配的已安装技能' : '暂无已安装技能'
        }</p>}
      </SkillTabs>
    </section>
    {detail && <Modal title={detail.skill.name} close={() => setDetailKey(undefined)}
      className={detail.managed || detail.repository ? 'installed-skill-dialog' : ''} dismissible={!busy}>
      <div className="plugin-detail">
        <p>{detail.skill.summary}</p>
        {detail.provided === 'system' && <small>{detail.skill.id} · 系统预装</small>}
        {installedRepository && <>
          <small>{installedRepository.projectId ? '项目 · ' + (detail.projectName ?? installedRepository.projectId) : '个人'} · {installedRepository.sourceName}</small>
          <small>{installedRepository.version ? '已安装 v' + installedRepository.version : '已安装旧版'}
            {availableUpdate(installedRepository) && <> · 可更新至 v{installedRepository.latestVersion}</>}
            {' · '}提交 <code>{installedRepository.commit.slice(0, 12)}</code>
          </small>
          {installedRepository.version && <RepositoryDownload itemId={installedRepository.itemId} version={installedRepository.version}
            installed={installedRepository} />}
          <InstalledRepositorySources installation={installedRepository} />
        </>}
        {detail.managed && <>
          <small>{detail.projectName ? '项目 · ' + detail.projectName : '个人'}</small>
          <small>{detail.skill.id} · 已安装 v{detail.managed.version} · 官方来源 · {detail.managed.source === 'market' ? '市场版本' : '作者版本'}</small>
          <InstalledManagedSkillSources installation={detail.managed} projectId={detail.managed.projectId} />
        </>}
        {error && <p role="alert" className="skill-error">{error}</p>}
        {refreshed && refreshed.row.commit === installedRepository?.commit && <p role="status">
          {refreshed.row.commit === refreshed.previousCommit ? '当前安装位置已是最新。' : '当前安装位置已更新到最新市场版本。'}
        </p>}
        {detailProjectId && <ProjectStatus error={projectRoles.error} loading={projectRoles.loading} label="正在读取项目权限…" reload={projectRoles.reload} />}
        {detailProjectId && projectRoles.data && !canManage && <small>项目技能由项目所有者管理。</small>}
        {!detail.provided && canManage && <div className="plugin-detail-actions">
          {installedRepository && availableUpdate(installedRepository) && <button type="button" className="line-button" disabled={!!busy}
            onClick={() => void refresh(detail, installedRepository)}>{busy === 'refresh' ? '正在更新…' : '更新到 v' + installedRepository.latestVersion}</button>}
          <button type="button" className="line-button" disabled={!!busy} onClick={() => void remove(detail)}>移除技能</button>
        </div>}
      </div>
    </Modal>}
    {replacement.dialog}
  </div>
}
