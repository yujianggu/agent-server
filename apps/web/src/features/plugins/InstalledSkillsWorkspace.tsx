import { useCallback, useEffect, useState, type ReactNode, type Ref } from 'react'
import { Box, ChevronRight, Puzzle, RefreshCw } from 'lucide-react'
import type { MarketKind, RepositorySkillInstallation } from '@agent-server/protocol'
import { api, ApiError, currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { Select } from '../../app/Select'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'
import type { Plugin } from './catalog'
import { MarketHeader } from './MarketHeader'
import { InstalledRepositorySources, useRepositorySkillInstallations } from './RepositorySkillInstallation'
import { isMarketVersionChanged, marketVersionChanged, RepositoryDownload, useRepositoryPreview } from './RepositorySkillPreview'
import { marketApi } from './market-api'
import { SkillCard } from './SkillCard'
import { useSkillReplacement } from './SkillReplacement'
import { SkillTabs } from './SkillTabs'
import { InstalledManagedSkillSources } from './SkillDetail'
import { managedPluginsApi } from './managed-plugins-api'
import { useInstalledPlugins } from './ManagedInstalledPlugins'
import {
  groupByProject, matchesEffectiveInstallation, pluginSkillEntries, repositoryEntry, scopeLabels, scopeOptions,
  withRefreshedInstallation, withoutRemovedInstallation, type InstalledEntry, type Scope,
} from './installed-packages'
import { managedSkillsApi } from './managed-skills-api'
import { notifyManagedSkillsChanged, useManagedSkillUpdates } from './managed-skill-events'
import { readSkillDirectory, skillCatalog, skillStorageKey, writeSkillDirectory } from './skill-directory'

function availableUpdate(row: RepositorySkillInstallation) {
  return row.latestVersion && row.latestVersion > (row.version ?? 0) ? row.latestVersion : undefined
}

type PluginControls = {
  query: string; onSearch: (query: string) => void; searchRef: Ref<HTMLInputElement>
  actions: ReactNode; records: ReactNode
}

type ProjectView = { id: string; kind: MarketKind; legacy?: ReactNode }

export function InstalledSkillsWorkspace({ workspaceKey, plugins, pluginControls, openPlugin, project }: {
  workspaceKey: string; plugins: Plugin[]; pluginControls?: PluginControls; project?: ProjectView; openPlugin?: (name: string) => void
}) {
  const kind = project?.kind ?? (pluginControls ? 'plugin' : 'skill')
  const plugin = kind === 'plugin'
  const showAllSkills = !project && !plugin
  const Icon = plugin ? Puzzle : Box
  const noun = plugin ? '插件' : '技能'
  const managedApi = plugin ? managedPluginsApi : managedSkillsApi
  const [scope, setScope] = useState<Scope>('all')
  const [search, setSearch] = useState('')
  const query = pluginControls?.query ?? search
  const [detailKey, setDetailKey] = useState<string>()
  const [busy, setBusy] = useState<'refresh' | 'remove'>()
  const [refreshResult, setRefreshResult] = useState<{ key: string; previousCommit: string; row: RepositorySkillInstallation }>()
  const [error, setError] = useState('')
  const [local, setLocal] = useState<string[]>([])
  const skillPersonal = useProjectRequest(managedSkillsApi.installations, '无法读取个人安装的技能。', 0, !plugin)
  const skillProjects = useProjectRequest(managedSkillsApi.projectInstallations, '无法读取项目安装的技能。', 0, !plugin)
  const system = useProjectRequest(managedApi.systemInstallations, `无法读取系统预装${noun}。`)
  const skillRepository = useRepositorySkillInstallations(workspaceKey, !plugin)
  const installedPlugins = useInstalledPlugins(workspaceKey, plugin || showAllSkills)
  const { personal, projects, repository } = plugin ? installedPlugins
    : { personal: skillPersonal, projects: skillProjects, repository: skillRepository }
  const projectId = project?.id
  const loadEffective = useCallback((signal: AbortSignal) => managedApi.effectiveInstallations(projectId!, signal),
    [managedApi, projectId])
  const effective = useProjectRequest(loadEffective, `无法读取项目生效${noun}。`, 0, !!projectId)
  const reloadEffective = effective.reload
  const reloadSystem = system.reload
  const replacement = useSkillReplacement(kind)
  const reloadPersonal = personal.reload
  const reloadProjects = projects.reload
  useManagedSkillUpdates(workspaceKey, useCallback(change => {
    if (change.kind !== 'directory') return
    if (projectId) { reloadEffective(); reloadSystem() }
    if (kind === 'skill') { reloadPersonal(); reloadProjects() }
  }, [reloadPersonal, reloadProjects, reloadEffective, reloadSystem, projectId, kind]), kind)

  const reloadLocal = useCallback(() => {
    if (!showAllSkills) return
    try { setLocal(readSkillDirectory(workspaceKey).installed) }
    catch { setError('无法读取浏览器中的技能记录。') }
  }, [workspaceKey, showAllSkills])
  useEffect(() => {
    if (!showAllSkills) return
    reloadLocal()
    function sync(event: StorageEvent) {
      if (event.key === null || event.key === skillStorageKey(workspaceKey)) reloadLocal()
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [workspaceKey, reloadLocal, showAllSkills])

  const entries: InstalledEntry[] = [
    ...(repository.personal.data?.items ?? []).map(repositoryEntry),
    ...(repository.projects.data?.items ?? []).map(repositoryEntry),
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
    ...(system.data?.items ?? []).map(installation => ({
      key: 'system/' + installation.skill.id, scope: 'system' as const, skill: installation.skill,
      provided: 'system' as const, system: installation,
    })),
    ...(showAllSkills ? pluginSkillEntries(installedPlugins.installations) : []),
    ...plugins.flatMap(plugin => plugin.skills.map(name => ({
      key: 'plugin/' + plugin.id + '/' + name, scope: 'user' as const, provided: 'plugin' as const,
      skill: { id: plugin.id + '/' + name, name, summary: '浏览器本地记录 · 来自插件「' + plugin.name + '」' },
    }))),
  ]
  const term = query.trim().toLowerCase()
  const visible = entries.filter(entry => {
    if (project) return effective.data?.items.some(pin => matchesEffectiveInstallation(entry, pin, project.id))
    if (scope !== 'all' && entry.scope !== scope) return false
    return [entry.skill.name, entry.skill.summary, entry.skill.id, entry.projectName, entry.repository?.sourceName, entry.system?.sourceName, scopeLabels[entry.scope], entry.scope]
      .some(field => field?.toLowerCase().includes(term))
  })
  const detail = (project ? visible : entries).find(item => item.key === detailKey)
  const detailProjectId = detail?.managed?.projectId ?? detail?.repository?.projectId
  const projectRoles = useProjectRequest(api.projects, '无法读取项目权限。', 0, !!detailProjectId)
  const canManage = !detailProjectId || projectRoles.data?.some(row => row.id === detailProjectId && row.role === 'owner')
  const refreshed = refreshResult?.key === detailKey ? refreshResult : undefined
  const installedRepository = refreshed && detail?.repository?.commit === refreshed.previousCommit ? refreshed.row : detail?.repository
  const updateVersion = installedRepository && availableUpdate(installedRepository)
  const updatePreview = useRepositoryPreview(installedRepository?.itemId ?? '', plugin && canManage ? updateVersion : undefined,
    installedRepository?.pluginCode ?? installedRepository?.title ?? '', kind, !!installedRepository?.pluginCode)
  const updateBlocked = plugin && !updatePreview.data?.executable
  const includedSkillRequests = [
    ['user', installedPlugins.personal, 'plugin-user'], ['project', installedPlugins.projects, 'plugin-project'],
    ['user', installedPlugins.repository.personal, 'plugin-repository-user'],
    ['project', installedPlugins.repository.projects, 'plugin-repository-project'],
  ] as const
  const requests = [['user', personal, 'user'], ['project', projects, 'project'], ['system', system, 'system'],
    ['user', repository.personal, 'repository-user'], ['project', repository.projects, 'repository-project'],
    ...(showAllSkills ? includedSkillRequests : [])] as const
  const activeRequests = requests.filter(([owner]) => scope === 'all' || owner === scope)

  function selectScope(next: Scope) {
    setScope(next)
    setError('')
  }

  async function refresh(entry: InstalledEntry, installation: RepositorySkillInstallation) {
    if (busy || updateBlocked || !updateVersion) return
    const session = currentSessionRevision()
    setBusy('refresh')
    setError('')
    setRefreshResult(undefined)
    try {
      const row = await replacement.run({ name: installation.title, projectId: installation.projectId },
        token => marketApi.refresh(installation.itemId, updateVersion, installation.projectId, token))
      if (!row || session !== currentSessionRevision()) return
      setRefreshResult({ key: entry.key, previousCommit: installation.commit, row })
      // The project view also needs its effective selection before changing the visible row.
      if (!project) {
        const list = installation.projectId ? repository.projects : repository.personal
        list.updateData(data => withRefreshedInstallation(data, installation, row))
      }
      notifyManagedSkillsChanged(workspaceKey, undefined, kind)
    } catch (failure) {
      if (session !== currentSessionRevision()) return
      if (isMarketVersionChanged(failure)) {
        setError(marketVersionChanged)
        notifyManagedSkillsChanged(workspaceKey, undefined, kind)
      } else setError(errorText(failure, '无法更新到最新市场版本。'))
    } finally {
      setBusy(undefined)
    }
  }

  async function remove() {
    const entry = detail
    if (!entry || entry.provided || busy) return
    const session = currentSessionRevision()
    setBusy('remove')
    setError('')
    try {
      if (installedRepository) {
        const { itemId, projectId, commit } = installedRepository
        await marketApi.uninstall(itemId, projectId, commit)
        if (session !== currentSessionRevision()) return
        const list = projectId ? repository.projects : repository.personal
        list.updateData(data => withoutRemovedInstallation(data, installedRepository, entry.repository?.commit))
        notifyManagedSkillsChanged(workspaceKey, undefined, kind)
      } else if (entry.managed) {
        const removed = entry.managed
        await managedApi.uninstall(entry.skill.id, removed, removed.projectId)
        if (session !== currentSessionRevision()) return
        if (removed.projectId) projects.updateData(data => withoutRemovedInstallation(data, removed))
        else personal.updateData(data => withoutRemovedInstallation(data, removed))
        notifyManagedSkillsChanged(workspaceKey, undefined, kind)
      } else {
        const current = readSkillDirectory(workspaceKey)
        const installed = current.installed.filter(id => id !== entry.skill.id)
        writeSkillDirectory(workspaceKey, { ...current, installed })
        setLocal(installed)
      }
      setRefreshResult(undefined)
      setDetailKey(undefined)
    } catch (failure) {
      if (session !== currentSessionRevision()) return
      setError(errorText(failure, `无法卸载${noun}。`))
      if (failure instanceof ApiError && failure.code === 'MARKET_INSTALLATION_CHANGED') notifyManagedSkillsChanged(workspaceKey, undefined, kind)
    }
    finally { setBusy(undefined) }
  }

  function renderCard(entry: InstalledEntry) {
    return <SkillCard kind={kind} key={entry.key} skill={entry.skill}
      meta={entry.repository && <span>{entry.repository.sourceName}</span>}
      labels={<>
        {(entry.repository?.pluginCode || entry.repository?.skillCode) && <li>代号 <code>{entry.skill.id}</code></li>}
        {scope !== 'project' && <li>{entry.projectName ? '项目 · ' + entry.projectName : entry.provided === 'system' ? '系统预装' : scopeLabels[entry.scope]}</li>}
        {entry.provided === 'plugin' && <li>插件内置</li>}
        {entry.managed && <li>已安装 v{entry.managed.version}</li>}
        {entry.system?.version && <li>已安装 v{entry.system.version}</li>}
        {entry.repository && <li>{entry.repository.version ? '已安装 v' + entry.repository.version : '已安装旧版'}</li>}
        {entry.repository && availableUpdate(entry.repository) && <li className="market-card-category">可更新至 v{entry.repository.latestVersion}</li>}
      </>}
      inspect={() => { setError(''); setRefreshResult(undefined); setDetailKey(entry.key) }} />
  }

  const localRecords = (scope === 'all' || scope === 'user') && pluginControls?.records
  const loading = effective.loading || activeRequests.some(([, request]) => request.loading)
  const hasError = effective.error || activeRequests.some(([, request]) => request.error)
  const statuses = activeRequests.map(([owner, request, key]) =>
    <ProjectStatus key={key} error={request.error && scopeLabels[owner] + ' · ' + request.error}
      reload={request.reload} loading={false} label="" />)

  return <>
    {project ? <section aria-labelledby={`project-installed-${kind}s-heading`}>
      <div className="project-section-header">
        <h2 id={`project-installed-${kind}s-heading`}>当前项目生效的{noun}</h2>
      </div>
      {statuses}
      <ProjectStatus error={effective.error} loading={loading} reload={effective.reload} label={`正在读取项目生效${noun}…`} />
      {visible.length > 0 && <ul className="project-list">
        {visible.map(entry => <li key={entry.key}>
          <button className="project-list-row" type="button" onClick={() => { setDetailKey(entry.key); setError('') }}>
            <Icon size={19} aria-hidden="true" />
            <span className="project-list-label"><strong>{entry.skill.name}</strong><small>{entry.skill.summary}</small></span>
            <small>{scopeLabels[entry.scope]} · {entry.system && !entry.system.version ? '系统预装'
              : 'v' + (entry.managed?.version ?? entry.repository?.version ?? entry.system?.version)}</small>
            <ChevronRight size={17} aria-hidden="true" />
          </button>
        </li>)}
      </ul>}
      {!visible.length && !loading && !hasError && <div className="project-empty"><p>当前项目还没有生效的{noun}。</p></div>}
      {project.legacy}
    </section> : <div className="plugin-page installed-skills-page">
      <MarketHeader title={'已安装' + noun} icon={Icon} searchLabel={'搜索已安装' + noun}
        query={query} onSearch={pluginControls?.onSearch ?? setSearch} searchRef={pluginControls?.searchRef}>
        {pluginControls?.actions}
        <label className="skill-scope-filter">
          <Select aria-label="安装归属" value={scope} onChange={event => selectScope(event.currentTarget.value as Scope)}>
            {scopeOptions.map(({ value, label }) => <option key={value} value={value}>{value === 'all' ? '全部归属' : label}</option>)}
          </Select>
        </label>
        <button type="button" className="icon-button market-action" aria-label={'刷新' + noun} title={'刷新' + noun}
          onClick={() => {
            setError('')
            if (scope === 'all' || scope === 'user') reloadLocal()
            activeRequests.forEach(([, request]) => request.reload())
          }}><RefreshCw size={17} /></button>
      </MarketHeader>
      <section aria-label="已安装">
        <SkillTabs label="安装归属" options={scopeOptions} value={scope} onChange={selectScope}>
          {statuses}
          {error && !detail && <p role="alert" className="skill-error">{error}</p>}
          {scope === 'project' ? Array.from(groupByProject(visible), ([id, group]) =>
            <details key={id} className="installed-skill-project" open>
              <summary>{group.name}</summary>
              <div className="market-card-grid">{group.entries.map(renderCard)}</div>
            </details>)
            : <div className="market-card-grid">{visible.map(renderCard)}</div>}
          {localRecords}
          {!visible.length && !localRecords && !hasError && <p className="skill-empty">{
            loading ? `正在读取${noun}…`
              : term ? '没有匹配的已安装' + noun : pluginControls ? '还没有已安装的插件' : '暂无已安装技能'
          }</p>}
        </SkillTabs>
      </section>
    </div>}
    {detail && <Modal title={detail.skill.name} close={() => setDetailKey(undefined)}
      className={detail.managed || detail.repository || detail.plugin ? 'installed-skill-dialog' : ''} dismissible={!busy}>
      <div className="plugin-detail">
        <p>{detail.skill.summary}</p>
        {detail.plugin && <>
          <small>技能随插件一起更新或移除。</small>
          {detail.plugin.managed && <InstalledManagedSkillSources kind="plugin" installation={detail.plugin.managed}
            projectId={detail.plugin.managed.projectId} initialPath={detail.plugin.path} />}
          {detail.plugin.repository && <InstalledRepositorySources kind="plugin" installation={detail.plugin.repository}
            initialPath={detail.plugin.path} />}
          {openPlugin && <button type="button" className="line-button" onClick={() => openPlugin(detail.plugin!.name)}>查看所属插件</button>}
        </>}
        {detail.system && <small>{detail.skill.id} · 系统预装{detail.system.sourceName && ' · ' + detail.system.sourceName}</small>}
        {detail.system?.version && <>
          <small>已安装 v{detail.system.version} · 清单版本 {detail.system.packageVersion}</small>
          <small>内置技能 {detail.system.pluginSkills?.length ?? 0} 个
            {detail.system.pluginSkills?.length ? ' · ' + detail.system.pluginSkills.map(skill => skill.id).join('、') : ''}
          </small>
        </>}
        {installedRepository && <>
          <small>{installedRepository.projectId ? '项目 · ' + (installedRepository.projectName ?? detail.projectName ?? installedRepository.projectId) : '个人'} · {installedRepository.sourceName}</small>
          {(installedRepository.pluginCode || installedRepository.skillCode) &&
            <small>代号 <code>{installedRepository.pluginCode ?? installedRepository.skillCode}</code></small>}
          <small>{installedRepository.version ? '已安装 v' + installedRepository.version : '已安装旧版'}
            {availableUpdate(installedRepository) && <> · 可更新至 v{installedRepository.latestVersion}</>}
            {' · '}提交 <code>{installedRepository.commit.slice(0, 12)}</code>
          </small>
          {installedRepository.version && <RepositoryDownload kind={kind} itemId={installedRepository.itemId} version={installedRepository.version}
            installed={installedRepository} />}
          <InstalledRepositorySources kind={kind} installation={installedRepository} />
        </>}
        {detail.managed && <>
          <small>{detail.projectName ? '项目 · ' + detail.projectName : '个人'}</small>
          <small>{detail.skill.id} · 已安装 v{detail.managed.version} · 官方来源 · {detail.managed.source === 'market' ? '市场版本' : '作者版本'}</small>
          <InstalledManagedSkillSources kind={kind} installation={detail.managed} projectId={detail.managed.projectId} />
        </>}
        {project && detail.scope === 'user' && <small>移除个人安装会影响所有使用此个人版本的项目。</small>}
        {error && <p role="alert" className="skill-error">{error}</p>}
        {refreshed && refreshed.row.commit === installedRepository?.commit && <p role="status">
          {refreshed.row.commit === refreshed.previousCommit ? '当前安装位置已是最新。' : '当前安装位置已更新到最新市场版本。'}
        </p>}
        {detailProjectId && <ProjectStatus error={projectRoles.error} loading={projectRoles.loading} label="正在读取项目权限…" reload={projectRoles.reload} />}
        {detailProjectId && projectRoles.data && !canManage && <small>项目{noun}由项目所有者管理。</small>}
        {!detail.provided && canManage && <div className="plugin-detail-actions">
          {plugin && updateVersion && <ProjectStatus error={updatePreview.error} loading={updatePreview.loading}
            reload={updatePreview.reload} label="正在检查插件新版本…" />}
          {plugin && updateVersion && updatePreview.data?.reason && <p role="status" className="skill-error">v{updateVersion} 暂不可更新。{updatePreview.data.reason}</p>}
          {installedRepository && updateVersion && <button type="button" className="line-button" disabled={!!busy || updateBlocked}
            onClick={() => void refresh(detail, installedRepository)}>{busy === 'refresh' ? '正在更新…' : '更新到 v' + installedRepository.latestVersion}</button>}
          <button type="button" className="line-button" disabled={!!busy} onClick={() => void remove()}>移除{noun}</button>
        </div>}
      </div>
    </Modal>}
    {replacement.dialog}
  </>
}
