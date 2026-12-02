import { useState, type FormEvent } from 'react'
import { Archive, PencilLine } from 'lucide-react'
import type { LibrarySpace } from '@agent-server/protocol'
import { errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { libraryApi } from './api'

export function LibrarySpaceSettings({ space, close, renamed, archived }: {
  space: LibrarySpace
  close: () => void
  renamed: () => void
  archived: () => void
}) {
  const [mode, setMode] = useState<'choose' | 'rename' | 'archive'>('choose')
  const [name, setName] = useState(space.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const title = mode === 'archive' ? '归档资料空间' : mode === 'rename' ? '重命名资料空间' : '空间操作'

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || (mode === 'rename' && !name.trim())) return
    setBusy(true)
    setError('')
    try {
      if (mode === 'archive') {
        await libraryApi.archive(space.id)
        archived()
      } else if (mode === 'rename') {
        await libraryApi.rename(space.id, name.trim())
        renamed()
      }
    } catch (failure) { setError(errorText(failure, '更新空间失败')) }
    finally { setBusy(false) }
  }

  return <Modal title={title} close={() => { if (!busy) close() }}>
    {mode === 'choose' ? <div className="dialog-results">
      <button type="button" className="dialog-option" onClick={() => setMode('rename')}><PencilLine size={16} />重命名资料空间</button>
      <button type="button" className="dialog-option" onClick={() => setMode('archive')}><Archive size={16} />归档资料空间</button>
    </div> : <form className="library-form" onSubmit={(event) => void submit(event)}>
      {mode === 'rename' ? <label>资料空间名称<input autoFocus required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} /></label>
        : <p>归档后，「{space.name}」将从侧栏移除，空间内的会话将失去该空间的访问入口。</p>}
      {error && <p className="library-error" role="alert">{error}</p>}
      <div className="modal-footer library-actions"><button type="button" className="library-button" disabled={busy} onClick={close}>取消</button>
        <button type="submit" className="solid-button" disabled={busy || (mode === 'rename' && !name.trim())}>{mode === 'rename' ? '保存名称' : '确认归档'}</button></div>
    </form>}
  </Modal>
}
