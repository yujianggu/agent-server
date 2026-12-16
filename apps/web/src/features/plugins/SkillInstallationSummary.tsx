import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { ManagedSkillDetail, ManagedSkillInstallation, ProjectSkillInstallation } from '@agent-server/protocol'
import { ApiError, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { Select } from '../../app/Select'
import { useProjectRequest } from '../projects/queries'
import { useManagedSkillUpdates } from './managed-skill-events'
import { managedPluginsApi, packageVersionLabel } from './managed-plugins-api'
import { managedSkillsApi } from './managed-skills-api'

type Kind = 'skill' | 'plugin'
type Target = { label: string; installation: ManagedSkillInstallation }

export function useAuthorInstallations(workspaceKey: string, kind: Kind, detail: ManagedSkillDetail) {
  const api = kind === 'plugin' ? managedPluginsApi : managedSkillsApi
  const { data, error, reload, loading } = useProjectRequest(api.projectInstallations, '无法读取项目安装记录。')
  useManagedSkillUpdates(workspaceKey, useCallback(change => {
    if (change.kind === 'directory') reload()
  }, [reload]), kind)

  // Archive usage includes other users and market installations. Only show the author's own installs here.
  const personal = detail.installation?.source === 'mine' ? detail.installation : null
  const projects = data?.items.filter(row => row.source === 'mine' && row.skill.id === detail.skill.id &&
    (!row.skill.workId || row.skill.workId === detail.skill.workId)) ?? []
  const targets: Target[] = projects.map(installation => ({
    label: `项目 · ${installation.projectName} · ${packageVersionLabel(installation)}`, installation,
  }))
  const userLabel = personal ? '用户维度 · ' + packageVersionLabel(personal) : ''
  return {
    personal, userLabel, projects, loading, error, reload,
    targets: personal ? [{ label: userLabel, installation: personal }, ...targets] : targets,
  }
}

function InstalledProjects({ projects }: { projects: ProjectSkillInstallation[] }) {
  const [open, setOpen] = useState<'hover' | 'pinned'>()
  const root = useRef<HTMLDivElement>(null)
  const listId = useId()
  useEffect(() => {
    if (!open) return
    function dismiss(event: Event) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(undefined)
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(undefined)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  return <div ref={root} className="skill-project-badge"
    onPointerEnter={event => { if (event.pointerType === 'mouse') setOpen(current => current ?? 'hover') }}
    onPointerLeave={() => setOpen(current => current === 'hover' ? undefined : current)}>
    <button type="button" className="skill-detail-state is-active" aria-expanded={!!open} aria-controls={listId}
      onClick={() => setOpen(current => current === 'pinned' ? undefined : 'pinned')}>
      项目维度 · {projects.length} 个项目<ChevronDown size={13} aria-hidden="true" />
    </button>
    <ul id={listId} aria-label="已安装项目" hidden={!open}>
      {projects.map(row => <li key={row.projectId}><span>{row.projectName}</span><strong>{packageVersionLabel(row)}</strong></li>)}
    </ul>
  </div>
}

export function SkillInstallationSummary({ state }: { state: ReturnType<typeof useAuthorInstallations> }) {
  return <>
    {state.personal && <span className="skill-detail-state is-active">{state.userLabel}</span>}
    {state.projects.length > 0 && <InstalledProjects projects={state.projects} />}
    {state.error ? <button type="button" className="skill-detail-state" title={state.error} onClick={state.reload}>
      项目安装读取失败，重试
    </button> : !state.targets.length && <span className="skill-detail-state">{state.loading ? '读取安装状态…' : '未安装'}</span>}
  </>
}

export function UninstallDialog({ kind, skill, targets, close, refresh }: {
  kind: Kind; skill: ManagedSkillDetail['skill']; targets: Target[]; close: () => void; refresh: () => void
}) {
  const noun = kind === 'plugin' ? '插件' : '技能'
  const api = kind === 'plugin' ? managedPluginsApi : managedSkillsApi
  const [selection, setSelection] = useState(targets.length === 1 ? '0' : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  const target = selection === '' ? undefined : targets[Number(selection)]
  async function uninstall() {
    if (!target || busy || stale) return
    setBusy(true)
    setError('')
    try {
      const row = target.installation
      await api.uninstall(skill.id, row, row.projectId)
      close()
      refresh()
    } catch (failure) {
      setError(errorText(failure, `无法卸载${noun}。`))
      if (failure instanceof ApiError && failure.code === 'MARKET_INSTALLATION_CHANGED') {
        setStale(true)
        refresh()
      }
    } finally { setBusy(false) }
  }
  return <Modal title={'卸载' + noun} close={close} dismissible={!busy}>
    <div className="plugin-add-form">
      <strong>{skill.name}</strong>
      {targets.length > 1 ? <label>卸载位置
        <Select value={selection} disabled={busy || stale} onChange={event => { setSelection(event.currentTarget.value); setError('') }}>
          <option value="" disabled>请选择卸载位置</option>
          {targets.map(({ label, installation }, index) =>
            <option key={installation.projectId ?? 'user'} value={index}>{label}</option>)}
        </Select>
      </label> : <p>卸载位置：{target?.label}</p>}
      <p>仅卸载所选位置的{noun}，其他位置的安装不受影响。</p>
      {error && <p role="alert">{error}</p>}
      <footer className="modal-footer">
        <button type="button" className="line-button" disabled={busy} onClick={close}>取消</button>
        <button type="button" className="solid-button skill-delete-confirm" disabled={!target || busy || stale}
          onClick={() => void uninstall()}>{busy ? '正在卸载…' : '确认卸载'}</button>
      </footer>
    </div>
  </Modal>
}
