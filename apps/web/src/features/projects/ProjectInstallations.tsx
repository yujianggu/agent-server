import { useEffect, useState } from 'react'
import { ChevronRight, Puzzle } from 'lucide-react'
import { expertGlyph } from '../../app/directory-icons'
import { InternalLink, type Navigate } from '../../app/navigation'
import { expertApi } from '../experts/api'
import { expertUrl } from '../experts/model'
import { installedPlugins, pluginDirectoryKey, readDirectory } from '../plugins/local-directory'
import { InstalledSkillsWorkspace } from '../plugins/InstalledSkillsWorkspace'
import { ProjectStatus } from './ProjectStatus'
import { useProjectRequest } from './queries'

function readPlugins(key: string) {
  try {
    return { plugins: installedPlugins(readDirectory(key)), error: '' }
  } catch {
    return { plugins: [], error: '无法读取本地插件记录。请检查浏览器存储权限。' }
  }
}

type ProjectInstallationProps = { workspaceKey: string; projectId: string }

export function ProjectInstalledSkills({ workspaceKey, projectId }: ProjectInstallationProps) {
  return <InstalledSkillsWorkspace workspaceKey={workspaceKey} plugins={[]} project={{ id: projectId, kind: 'skill' }} />
}

export function ProjectInstalledPlugins({ workspaceKey, projectId }: ProjectInstallationProps) {
  const key = pluginDirectoryKey(workspaceKey)
  const [{ plugins, error }, setResult] = useState(() => readPlugins(key))
  const reload = () => setResult(readPlugins(key))

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === null || event.key === key) setResult(readPlugins(key))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [key])

  const legacy = <>
    <ProjectStatus error={error} loading={false} reload={reload} label="" />
    {!!plugins.length && <section aria-labelledby="local-plugins-heading">
      <h3 id="local-plugins-heading">本地记录</h3>
      <p>仅保存在此浏览器，不参与项目运行。</p>
      <ul className="project-list">
        {plugins.map(plugin => <li key={plugin.id}>
          <div className="project-list-row">
            <Puzzle size={19} aria-hidden="true" />
            <span className="project-list-label"><strong>{plugin.name}</strong>{plugin.summary && <small>{plugin.summary}</small>}</span>
          </div>
        </li>)}
      </ul>
    </section>}
  </>
  return <InstalledSkillsWorkspace workspaceKey={workspaceKey} plugins={[]} project={{ id: projectId, kind: 'plugin', legacy }} />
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
