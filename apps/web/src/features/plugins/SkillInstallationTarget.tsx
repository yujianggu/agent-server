import { useEffect, useId, useState } from 'react'
import { CircleHelp } from 'lucide-react'
import { api } from '../../api/client'
import { Select } from '../../app/Select'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'

function InstallationScopeHelp({ id }: { id: string }) {
  const [open, setOpen] = useState<'preview' | 'pinned'>()
  useEffect(() => {
    if (!open) return
    function dismiss(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(undefined)
    }
    document.addEventListener('keydown', dismiss)
    return () => document.removeEventListener('keydown', dismiss)
  }, [open])

  return <span className="skill-id-help"
    onPointerEnter={() => setOpen(current => current ?? 'preview')}
    onPointerLeave={event => {
      if (open !== 'pinned' && !event.currentTarget.contains(document.activeElement)) setOpen(undefined)
    }}>
    <button type="button" aria-label="查看安装范围说明" aria-describedby={id} aria-expanded={!!open}
      onFocus={() => setOpen('preview')} onBlur={() => setOpen(undefined)}
      onClick={event => {
        event.currentTarget.focus()
        setOpen(current => current === 'pinned' ? undefined : 'pinned')
      }}>
      <CircleHelp size={15} aria-hidden="true" />
    </button>
    <span className="skill-id-tooltip" id={id} role="tooltip" hidden={!open}>
      <strong>用户维度</strong>：安装到你的账号，可跨项目使用。<br />
      <strong>选择项目</strong>：仅在该项目中生效。同一代号在两处都已安装时，项目内优先使用项目版本。
    </span>
  </span>
}

export function SkillInstallationTarget({ projectId, onChange, disabled, includeUser = true, label = '安装位置' }: {
  projectId?: string
  onChange: (projectId: string | undefined, name: string) => void
  disabled?: boolean
  includeUser?: boolean
  label?: string
}) {
  const fieldId = useId()
  const helpId = fieldId + '-help'
  const projects = useProjectRequest(api.projects, '无法读取可选项目。')
  const targets = projects.data?.filter(project => !includeUser || project.role === 'owner')
  return <>
    <div className="skill-install-field">
      <div className="skill-id-label">
        <label htmlFor={fieldId}>{label}</label>
        {includeUser && <InstallationScopeHelp id={helpId} />}
      </div>
      <Select id={fieldId} aria-describedby={includeUser ? helpId : undefined}
        aria-busy={projects.loading} value={projectId ?? ''} disabled={disabled}
        onChange={event => {
          const select = event.currentTarget
          onChange(select.value || undefined, select.selectedOptions[0]!.text)
        }}>
        <option value="">{includeUser ? '用户维度' : '全部项目'}</option>
        {includeUser && projects.loading && <option disabled>正在读取可选项目…</option>}
        {projectId && !targets?.some(project => project.id === projectId) &&
          <option value={projectId} disabled>{projects.loading ? '正在读取所选项目…' : '所选项目不可用'}</option>}
        {targets?.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
      </Select>
    </div>
    <ProjectStatus error={projects.error} loading={false} label="" reload={projects.reload} />
  </>
}
