import { useCallback } from 'react'
import type { PluginInstallation } from './installed-packages'
import { useProjectRequest } from '../projects/queries'
import { useRepositorySkillInstallations } from './RepositorySkillInstallation'
import { managedPluginsApi } from './managed-plugins-api'
import { useManagedPluginUpdates } from './managed-plugin-events'

export function useInstalledPlugins(workspaceKey: string, enabled = true) {
  const personal = useProjectRequest(managedPluginsApi.installations, '无法读取个人安装的插件。', 0, enabled)
  const projects = useProjectRequest(managedPluginsApi.projectInstallations, '无法读取项目安装的插件。', 0, enabled)
  const repository = useRepositorySkillInstallations(workspaceKey, enabled, 'plugin')
  const reloadPersonal = personal.reload
  const reloadProjects = projects.reload
  useManagedPluginUpdates(workspaceKey, useCallback(update => {
    if (enabled && update.kind === 'directory') { reloadPersonal(); reloadProjects() }
  }, [enabled, reloadPersonal, reloadProjects]))
  const installations: PluginInstallation[] = [
    ...(personal.data?.items ?? []).map(managed => ({ name: managed.skill.name, managed })),
    ...(projects.data?.items ?? []).map(managed => ({ name: managed.skill.name, managed, projectName: managed.projectName })),
    ...[...(repository.personal.data?.items ?? []), ...(repository.projects.data?.items ?? [])]
      .map(row => ({ name: row.title, repository: row, projectName: row.projectName })),
  ]
  return { installations, personal, projects, repository }
}
