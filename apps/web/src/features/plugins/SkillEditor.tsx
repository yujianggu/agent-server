import { useId, useRef, useState, type FormEvent } from 'react'
import { directoryIcons, managedSkillIdSchema, type DirectoryIcon, type ManagedSkill, type ManagedSkillCreateInput } from '@agent-server/protocol'
import { errorText } from '../../api/client'
import { DirectoryIconPicker } from '../../app/DirectoryIconPicker'
import { Modal } from '../../app/Modal'

export function SkillEditor({ initial, close, onSave }: {
  initial?: ManagedSkill; close: () => void; onSave: (skill: ManagedSkillCreateInput) => Promise<void>
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const [icon, setIcon] = useState<DirectoryIcon>(initial?.icon ?? 'sparkles')
  const nameId = useId()

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return
    const data = new FormData(event.currentTarget)
    const id = initial?.id ?? String(data.get('id') ?? '')
    const name = String(data.get('name') ?? '').trim()
    const summary = String(data.get('summary') ?? '').trim()
    if (!managedSkillIdSchema.safeParse(id).success) {
      setError('技能代号可使用 1–64 个小写英文字母、数字，或以单个连字符连接。')
      return
    }
    if (!name || !summary) { setError('请填写技能名称和说明。'); return }
    submitting.current = true
    setBusy(true)
    setError('')
    try { await onSave({ id, name, summary, icon }) }
    catch (failure) { setError(errorText(failure, '保存失败，请重试。')) }
    finally { submitting.current = false; setBusy(false) }
  }

  return <Modal title={initial ? '编辑信息' : '创建技能'} close={close} dismissible={!busy}>
    <form className="plugin-add-form" onSubmit={event => void submit(event)}>
      <div className="skill-name-field">
        <label htmlFor={nameId}>技能名称</label>
        <div className="directory-name-field">
          <DirectoryIconPicker label="技能图标" icons={directoryIcons} value={icon} onChange={setIcon} disabled={busy} />
          <input id={nameId} name="name" defaultValue={initial?.name} required maxLength={80} disabled={busy} />
        </div>
      </div>
      <label>技能代号<input name="id" defaultValue={initial?.id} readOnly={!!initial} required maxLength={64}
        spellCheck={false} autoCapitalize="none" aria-describedby={nameId + '-id-help'} disabled={busy} /></label>
      <small id={nameId + '-id-help'}>{initial ? '技能代号已固定。' : '全平台唯一，创建后固定。例如 meeting-notes。'}</small>
      <label>技能说明<textarea name="summary" defaultValue={initial?.summary} required maxLength={500} rows={3} disabled={busy} /></label>
      {error && <p role="alert" className="skill-error">{error}</p>}
      <footer className="modal-footer">
        <button type="button" onClick={close} disabled={busy}>取消</button>
        <button type="submit" className="solid-button" disabled={busy}>保存技能</button>
      </footer>
    </form>
  </Modal>
}
