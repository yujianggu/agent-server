import { useId, useRef, useState, type FormEvent } from 'react'
import { CircleHelp } from 'lucide-react'
import { directoryIcons, managedSkillIdSchema, newManagedSkillIdSchema, type DirectoryIcon, type ManagedSkill, type ManagedSkillCreateInput } from '@agent-server/protocol'
import { errorText } from '../../api/client'
import { DirectoryIconPicker } from '../../app/DirectoryIconPicker'
import { Modal } from '../../app/Modal'

export function SkillEditor({ initial, close, onSave, kind = 'skill' }: {
  initial?: ManagedSkill; close: () => void; onSave: (skill: ManagedSkillCreateInput) => Promise<void>
  kind?: 'skill' | 'plugin'
}) {
  const noun = kind === 'plugin' ? '插件' : '技能'
  const creatingSkill = kind === 'skill' && !initial
  const [error, setError] = useState('')
  const [idError, setIdError] = useState('')
  const idField = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const [icon, setIcon] = useState<DirectoryIcon>(initial?.icon ?? 'sparkles')
  const [idHelpOpen, setIdHelpOpen] = useState(false)
  const nameId = useId()
  const codeId = nameId + '-id'
  const codeHelpId = codeId + '-help'
  const codeDescription = [idError && codeId + '-error', codeHelpId, creatingSkill && codeId + '-example'].filter(Boolean).join(' ')

  function validateNewSkillId(id: string) {
    const result = newManagedSkillIdSchema.safeParse(id)
    setIdError(result.success ? '' : result.error.issues[0]!.message)
    return result.success
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return
    const data = new FormData(event.currentTarget)
    const id = initial?.id ?? String(data.get('id') ?? '')
    const name = String(data.get('name') ?? '').trim()
    const summary = String(data.get('summary') ?? '').trim()
    if (creatingSkill && !validateNewSkillId(id)) {
      idField.current?.focus()
      return
    }
    if (!creatingSkill && !managedSkillIdSchema.safeParse(id).success) {
      setError(`${noun}代号可使用 1–64 个小写英文字母、数字，或以单个连字符连接。`)
      return
    }
    if (!name || !summary) { setError(`请填写${noun}名称和说明。`); return }
    submitting.current = true
    setBusy(true)
    setError('')
    try { await onSave({ id, name, summary, icon }) }
    catch (failure) { setError(errorText(failure, '保存失败，请重试。')) }
    finally { submitting.current = false; setBusy(false) }
  }

  return <Modal title={initial ? '编辑信息' : `创建${noun}`} close={close} dismissible={!busy}
    onEscape={() => { if (idHelpOpen) setIdHelpOpen(false); else close() }}>
    <form className="plugin-add-form" onSubmit={event => void submit(event)}>
      <div className="skill-name-field">
        <label htmlFor={nameId}>{noun}名称</label>
        <div className="directory-name-field">
          <DirectoryIconPicker label={`${noun}图标`} icons={directoryIcons} value={icon} onChange={setIcon} disabled={busy} />
          <input id={nameId} name="name" defaultValue={initial?.name} required maxLength={80} disabled={busy} />
        </div>
      </div>
      <div className="skill-id-field">
        <div className="skill-id-label">
          <label htmlFor={codeId}>{noun}代号</label>
          {!initial && <span className="skill-id-help" onPointerEnter={() => setIdHelpOpen(true)} onPointerLeave={event => {
            if (!event.currentTarget.contains(event.currentTarget.ownerDocument.activeElement)) setIdHelpOpen(false)
          }}>
            <button type="button" aria-label="查看代号说明" aria-describedby={codeHelpId}
              onFocus={() => setIdHelpOpen(true)} onBlur={() => setIdHelpOpen(false)}
              onClick={event => { event.currentTarget.focus(); setIdHelpOpen(true) }}>
              <CircleHelp size={15} aria-hidden="true" />
            </button>
            <span className="skill-id-tooltip" id={codeHelpId} role="tooltip" hidden={!idHelpOpen}>
              {creatingSkill ? '以小写英文字母开头，可含数字，词间用单个短横线连接，最长 64 位。同一作者的技能代号须唯一，创建后固定。'
                : '全平台唯一，创建后固定。例如 meeting-notes。'}
            </span>
          </span>}
        </div>
        <input ref={idField} id={codeId} name="id" defaultValue={initial?.id} readOnly={!!initial} required
          maxLength={creatingSkill ? undefined : 64}
          onBlur={creatingSkill ? event => validateNewSkillId(event.currentTarget.value) : undefined}
          onInvalid={creatingSkill ? event => validateNewSkillId(event.currentTarget.value) : undefined}
          onChange={idError ? event => validateNewSkillId(event.currentTarget.value) : undefined}
          spellCheck={false} autoCapitalize="none" aria-invalid={idError ? true : undefined}
          aria-describedby={codeDescription} disabled={busy} />
        {creatingSkill && <small id={codeId + '-example'} className="skill-id-example">代号示例 <code>meeting-notes</code></small>}
        {idError && <small id={codeId + '-error'} className="skill-error" role="alert">{idError}</small>}
      </div>
      {initial && <small id={codeHelpId}>{noun}代号已固定。</small>}
      <label>{noun}说明<textarea name="summary" defaultValue={initial?.summary} required maxLength={500} rows={3} disabled={busy} /></label>
      {error && <p role="alert" className="skill-error">{error}</p>}
      <footer className="modal-footer">
        <button type="button" onClick={close} disabled={busy}>取消</button>
        <button type="submit" className="solid-button" disabled={busy}>保存{noun}</button>
      </footer>
    </form>
  </Modal>
}
