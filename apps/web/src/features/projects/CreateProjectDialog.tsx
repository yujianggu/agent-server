import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ChevronDown } from 'lucide-react'
import { projectIcons, projectNameSchema, type CreateProjectInput, type ProjectIcon, type ProjectSummary } from '@agent-server/protocol'
import { api, ApiError, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { projectIconOptions } from './model'

export function CreateProjectDialog({ close, created }: { close: () => void; created: (project: ProjectSummary) => void }) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [icon, setIcon] = useState<ProjectIcon>('folder')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [nameConflict, setNameConflict] = useState('')
  const nameInput = useRef<HTMLInputElement>(null)
  const attempt = useRef<{ body: CreateProjectInput; key: string } | undefined>(undefined)

  useEffect(() => { nameInput.current?.focus() }, [])
  useEffect(() => { if (nameConflict) nameInput.current?.focus() }, [nameConflict])

  const parsedName = projectNameSchema.safeParse(name)
  const nameError = nameConflict || (name && !parsedName.success ? parsedName.error.issues[0]?.message : '')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (!parsedName.success || nameConflict) {
      nameInput.current?.focus()
      return
    }
    const body = { name: parsedName.data, description: description.trim(), icon }
    if (!body.description) {
      setError('请填写项目描述')
      return
    }
    const prior = attempt.current
    const key = prior?.body.name === body.name && prior.body.description === body.description && prior.body.icon === body.icon
      ? prior.key : crypto.randomUUID()
    attempt.current = { body, key }
    setError('')
    setBusy(true)
    try {
      const project = await api.createProject(body, key)
      created(project)
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'PROJECT_NAME_TAKEN') {
        setNameConflict(failure.message)
      } else {
        setError(errorText(failure, '创建项目失败，请重试'))
      }
    } finally {
      setBusy(false)
    }
  }

  const cancel = () => { if (!busy) close() }

  return <Modal title="创建项目" close={cancel}>
    <form className="project-form" onSubmit={(event) => void submit(event)}>
      <label htmlFor="project-name">项目名称</label>
      <div className="project-name-field">
        <ProjectIconPicker value={icon} onChange={setIcon} disabled={busy} />
        <input id="project-name" ref={nameInput} value={name} onChange={(event) => {
          setName(event.target.value)
          setNameConflict('')
        }} aria-invalid={!!nameError} aria-describedby={nameError ? 'project-name-error' : undefined}
          maxLength={80} placeholder="输入项目名称" required disabled={busy} />
      </div>
      {nameError && <p id="project-name-error" className="project-mutation-error" role="alert">{nameError}</p>}
      <label htmlFor="project-description">项目描述</label>
      <textarea id="project-description" value={description} onChange={(event) => setDescription(event.target.value)}
        maxLength={1000} rows={4} placeholder="说明项目目标或用途" required disabled={busy} />
      {error && <p className="project-mutation-error" role="alert">{error}</p>}
      <div className="modal-footer project-modal-actions">
        <button type="button" className="project-button" onClick={cancel} disabled={busy}>取消</button>
        <button type="submit" className="solid-button project-button" disabled={busy}>{busy ? '正在创建…' : '创建项目'}</button>
      </div>
    </form>
  </Modal>
}

function ProjectIconPicker({ value, onChange, disabled }: {
  value: ProjectIcon; onChange: (icon: ProjectIcon) => void; disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const selected = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const Icon = projectIconOptions[value].icon

  useEffect(() => {
    if (!open) return
    selected.current?.focus({ preventScroll: true })
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismissOutside)
    return () => document.removeEventListener('pointerdown', dismissOutside)
  }, [open])

  function close() {
    setOpen(false)
    trigger.current?.focus()
  }

  return <div className="project-icon-picker" ref={root}
    onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}
    onKeyDown={(event) => {
      if (open && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }}>
    <button ref={trigger} className="project-icon-trigger" type="button" aria-label="更换项目图标"
      title="更换项目图标" aria-expanded={open} aria-controls={open ? panelId : undefined}
      disabled={disabled} onClick={() => setOpen(!open)}>
      <Icon size={20} /><ChevronDown size={13} />
    </button>
    {open && <div id={panelId} className="project-icon-options" role="group" aria-label="项目图标">
      {projectIcons.map((key) => {
        const { icon: Option, label } = projectIconOptions[key]
        return <button ref={key === value ? selected : undefined} key={key} type="button" className="icon-button"
          aria-label={label} title={label} aria-pressed={key === value} onClick={() => { onChange(key); close() }}>
          <Option size={20} />
        </button>
      })}
    </div>}
  </div>
}
