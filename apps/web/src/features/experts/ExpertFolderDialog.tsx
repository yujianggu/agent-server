import { useRef, useState, type FormEvent } from 'react'
import { expertFolderInputSchema, type ExpertFolder } from '@agent-server/protocol'
import { currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { expertApi } from './api'

export function ExpertFolderDialog({ folder, close, saved }: {
  folder?: ExpertFolder
  close: () => void
  saved: (folder: ExpertFolder) => void
}) {
  const [name, setName] = useState(folder?.name ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current) return
    const input = expertFolderInputSchema.safeParse({ name })
    if (!input.success) {
      setError('请输入有效的分类名称。')
      return
    }
    const revision = currentSessionRevision()
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const result = folder ? await expertApi.renameFolder(folder.id, input.data) : await expertApi.createFolder(input.data)
      if (currentSessionRevision() === revision) saved(result)
    } catch (error) {
      if (currentSessionRevision() === revision) setError(errorText(error, '保存分类失败，请重试。'))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return <Modal title={folder ? '重命名分类' : '新建分类'} close={close} dismissible={!busy}>
    <form onSubmit={submit}>
      <label className="expert-field">分类名称
        <input autoFocus maxLength={80} value={name} onChange={event => setName(event.target.value)} required disabled={busy} />
      </label>
      {error && <p className="expert-error" role="alert">{error}</p>}
      <div className="expert-actions expert-folder-dialog-actions">
        <button className="expert-button" type="button" onClick={close} disabled={busy}>取消</button>
        <button className="expert-button solid-button" type="submit" disabled={busy}>{folder ? '保存' : '创建'}</button>
      </div>
    </form>
  </Modal>
}
