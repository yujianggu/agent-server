import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ChevronDown } from 'lucide-react'
import { projectIcons, type CreateProjectInput, type ProjectIcon, type ProjectSummary } from '@agent-server/protocol'
import { api, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { projectIconOptions } from './model'

export function CreateProjectDialog({ close, created }: { close: () => void; created: (project: ProjectSummary) => void }) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [icon, setIcon] = useState<ProjectIcon>('folder')
  const [iconsOpen, setIconsOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const nameInput = useRef<HTMLInputElement>(null)
  const iconButton = useRef<HTMLButtonElement>(null)
  const attempt = useRef<{ body: CreateProjectInput; key: string } | undefined>(undefined)

  useEffect(() => { nameInput.current?.focus() }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const body = { name: name.trim(), description: description.trim(), icon }
    if (!body.name || !body.description) {
      setError('请填写项目名称和描述')
      if (!body.name) nameInput.current?.focus()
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
      setError(errorText(failure, '创建项目失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  const Icon = projectIconOptions[icon].icon
  const cancel = () => { if (!busy) close() }

  return <Modal title="创建项目" close={cancel}>
    <form className="project-form" onSubmit={(event) => void submit(event)}>
      <label htmlFor="project-name">项目名称</label>
      <div className="project-name-field">
        <button ref={iconButton} className="project-icon-trigger" type="button" aria-label="更换项目图标"
          title="更换项目图标" aria-expanded={iconsOpen} disabled={busy} onClick={() => setIconsOpen((value) => !value)}>
          <Icon size={20} /><ChevronDown size={13} />
        </button>
        <input id="project-name" ref={nameInput} value={name} onChange={(event) => setName(event.target.value)}
          maxLength={80} placeholder="输入项目名称" required disabled={busy} />
      </div>
      {iconsOpen && <div className="project-icon-options" role="group" aria-label="项目图标">
        {projectIcons.map((value) => {
          const { label, icon: Option } = projectIconOptions[value]
          return <button className="icon-button" key={value} type="button" aria-label={label} title={label}
            aria-pressed={icon === value} disabled={busy} onClick={() => {
              setIcon(value)
              setIconsOpen(false)
              iconButton.current?.focus()
            }}><Option size={20} /></button>
        })}
      </div>}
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
