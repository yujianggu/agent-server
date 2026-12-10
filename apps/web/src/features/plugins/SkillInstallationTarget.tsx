import { api } from '../../api/client'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'

export function SkillInstallationTarget({ projectId, onChange, disabled, includeUser = true, label = '安装位置' }: {
  projectId?: string
  onChange: (projectId: string | undefined, name: string) => void
  disabled?: boolean
  includeUser?: boolean
  label?: string
}) {
  const projects = useProjectRequest(api.projects, '无法读取可选项目。')
  const targets = projects.data?.filter(project => !includeUser || project.role === 'owner')
  return <>
    <label>{label}<select aria-label={label} aria-busy={projects.loading} value={projectId ?? ''} disabled={disabled}
      onChange={event => {
        const select = event.currentTarget
        onChange(select.value || undefined, select.selectedOptions[0]!.text)
      }}>
      <option value="">{includeUser ? '用户（当前账号）' : '全部项目'}</option>
      {includeUser && projects.loading && <option disabled>正在读取可选项目…</option>}
      {projectId && !targets?.some(project => project.id === projectId) &&
        <option value={projectId} disabled>{projects.loading ? '正在读取所选项目…' : '所选项目不可用'}</option>}
      {targets?.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
    </select></label>
    <ProjectStatus error={projects.error} loading={false} label="" reload={projects.reload} />
  </>
}
