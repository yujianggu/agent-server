import { useEffect, useState } from 'react'
import { ChevronRight, Puzzle } from 'lucide-react'
import { directoryIconOptions, expertGlyph } from '../../app/directory-icons'
import { InternalLink, type Navigate } from '../../app/navigation'
import { expertApi } from '../experts/api'
import { expertUrl } from '../experts/model'
import { installedPlugins, pluginDirectoryKey, readDirectory } from '../plugins/local-directory'
import { ManagedInstalledPluginDetails, useInstalledManagedPlugins } from '../plugins/ManagedInstalledPlugins'
import { packageVersionLabel } from '../plugins/managed-plugins-api'
import { ProjectStatus } from './ProjectStatus'
import { useProjectRequest } from './queries'

function readPlugins(key: string) {
  try {
    return { plugins: installedPlugins(readDirectory(key)), error: '' }
  } catch {
    return { plugins: [], error: '无法读取本地插件记录。请检查浏览器存储权限。' }
  }
}

export function ProjectInstalledPlugins({ workspaceKey }: { workspaceKey: string }) {
  const key = pluginDirectoryKey(workspaceKey)
  const [{ plugins, error }, setResult] = useState(() => readPlugins(key))
  const managed = useInstalledManagedPlugins(workspaceKey)
  const [detailId, setDetailId] = useState<string>()
  const detail = managed.installations.find(({ skill }) => skill.id === detailId)
  const reload = () => setResult(readPlugins(key))

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === null || event.key === key) setResult(readPlugins(key))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [key])

  return <section aria-labelledby="project-installed-plugins-heading">
    <div className="project-section-header">
      <h2 id="project-installed-plugins-heading">当前账号已安装的插件</h2>
    </div>
    <ProjectStatus error={error} loading={false} reload={reload} label="" />
    <ProjectStatus error={managed.error} loading={managed.loading} reload={managed.reload} label="正在读取已安装插件…" />
    {(!!plugins.length || !!managed.installations.length) && <ul className="project-list">
      {managed.installations.map(installation => {
        const { skill } = installation
        const Icon = skill.icon ? directoryIconOptions[skill.icon].icon : Puzzle
        return <li key={'managed/' + skill.id}>
          <button className="project-list-row" type="button" onClick={() => setDetailId(skill.id)}>
            <Icon size={19} aria-hidden="true" />
            <span className="project-list-label"><strong>{skill.name}</strong><small>{skill.summary}</small></span>
            <small>{packageVersionLabel(installation)}</small>
            <ChevronRight size={17} aria-hidden="true" />
          </button>
        </li>
      })}
      {plugins.map(plugin => <li key={'legacy/' + plugin.id}>
        <div className="project-list-row">
          <Puzzle size={19} aria-hidden="true" />
          <span className="project-list-label"><strong>{plugin.name}</strong>{plugin.summary && <small>{plugin.summary}</small>}</span>
        </div>
      </li>)}
    </ul>}
    {!error && !managed.error && !managed.loading && !plugins.length && !managed.installations.length &&
      <div className="project-empty"><p>当前账号还没有已安装的插件。</p></div>}
    {detail && <ManagedInstalledPluginDetails key={detail.skill.id} installation={detail} workspaceKey={workspaceKey}
      close={() => setDetailId(undefined)} />}
  </section>
}

export function ProjectInstalledExperts({ navigate }: { navigate: Navigate }) {
  const { data, error, loading, reload } = useProjectRequest(expertApi.list, '已装专家加载失败')
  const experts = data?.filter(expert => expert.installedVersion != null)

  return <section aria-labelledby="project-installed-experts-heading">
    <div className="project-section-header">
      <h2 id="project-installed-experts-heading">当前账号已安装的专家</h2>
    </div>
    <ProjectStatus error={error} loading={loading} reload={reload} label="正在加载已装专家…" />
    {!!experts?.length && <ul className="project-list">
      {experts.map(expert => {
        const Icon = expertGlyph(expert.icon)
        return <li key={expert.id}>
          <InternalLink className="project-list-row" href={expertUrl(expert.id)} navigate={navigate}
            aria-labelledby={`project-installed-expert-${expert.id}`}>
            <Icon size={19} aria-hidden="true" />
            <span className="project-list-label">
              <strong id={`project-installed-expert-${expert.id}`}>{expert.name}</strong>
              {expert.description && <small>{expert.description}</small>}
            </span>
            {!expert.enabled && <small>已停用</small>}
            <ChevronRight size={17} aria-hidden="true" />
          </InternalLink>
        </li>
      })}
    </ul>}
    {experts?.length === 0 && <div className="project-empty"><p>当前账号还没有已安装的专家。</p></div>}
  </section>
}
