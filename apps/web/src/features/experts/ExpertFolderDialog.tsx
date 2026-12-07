import { useId, useRef, useState, type FormEvent } from 'react'
import { directoryIcons, expertFolderInputSchema, type DirectoryIcon, type ExpertFolder } from '@agent-server/protocol'
import { currentSessionRevision, errorText } from '../../api/client'
import { DirectoryIconPicker } from '../../app/DirectoryIconPicker'
import { Modal } from '../../app/Modal'
import { expertApi } from './api'

export function ExpertFolderDialog({ folder, close, saved }: {
  folder?: ExpertFolder
  close: () => void
  saved: (folder: ExpertFolder) => void
}) {
  const [name, setName] = useState(folder?.name ?? '')
  const [icon, setIcon] = useState<DirectoryIcon>(folder?.icon ?? 'folder')
  const [description, setDescription] = useState(folder?.description ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const nameId = useId()

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current) return
    const input = expertFolderInputSchema.safeParse({ name, icon, description })
    if (!input.success) {
      setError(input.error.issues[0]?.message ?? '请检查分类信息。')
      return
    }
    const changes = {
      name: input.data.name === folder?.name ? undefined : input.data.name,
      icon: input.data.icon === folder?.icon ? undefined : input.data.icon,
      description: input.data.description === folder?.description ? undefined : input.data.description,
    }
    if (folder && Object.values(changes).every(value => value === undefined)) {
      close()
      return
    }
    const revision = currentSessionRevision()
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const result = folder ? await expertApi.updateFolder(folder.id, changes) : await expertApi.createFolder(input.data)
      if (currentSessionRevision() === revision) saved(result)
    } catch (error) {
      if (currentSessionRevision() === revision) setError(errorText(error, '保存分类失败，请重试。'))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return <Modal title={folder ? '编辑分类' : '新建分类'} close={close} dismissible={!busy}>
    <form className="expert-folder-form" onSubmit={submit}>
      <label htmlFor={nameId}>分类名称</label>
      <div className="directory-name-field">
        <DirectoryIconPicker label="分类图标" icons={directoryIcons} value={icon} onChange={setIcon} disabled={busy} />
        <input id={nameId} autoFocus maxLength={80} value={name} onChange={event => setName(event.target.value)} required disabled={busy} />
      </div>
      <label className="expert-field">分类描述
        <textarea value={description} rows={3} maxLength={1000} placeholder="说明分类用途（选填）"
          onChange={event => setDescription(event.target.value)} disabled={busy} />
      </label>
      {error && <p className="expert-error" role="alert">{error}</p>}
      <div className="expert-actions expert-folder-dialog-actions">
        <button className="expert-button" type="button" onClick={close} disabled={busy}>取消</button>
        <button className="expert-button solid-button" type="submit" disabled={busy}>{folder ? '保存' : '创建'}</button>
      </div>
    </form>
  </Modal>
}
