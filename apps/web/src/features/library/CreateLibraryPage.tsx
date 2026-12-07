import { useRef, useState, type FormEvent } from 'react'
import { libraryUploadSizeLimit } from '@agent-server/protocol'
import { errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { libraryApi } from './api'
import { encodeLibraryBytes } from './model'

const maxFileNameLength = 180

export function CreateLibraryPage({ sourceId, close, created }: { sourceId: string; close: () => void; created: () => void }) {
  const [name, setName] = useState('')
  const [markdown, setMarkdown] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const attempt = useRef<{ name: string; markdown: string; key: string } | undefined>(undefined)
  const stem = name.trim().replace(/\.md$/i, '').trimEnd()
  const canSave = !!stem && !!markdown.trim()

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!canSave || busy) return
    const fileName = `${stem}.md`
    if (fileName.length > maxFileNameLength || /[\\/\u0000-\u001f\u007f]/u.test(stem)) {
      setError('请输入有效的文件名，含 .md 后缀最多 180 个字符。')
      return
    }
    const bytes = new TextEncoder().encode(markdown)
    if (bytes.length > libraryUploadSizeLimit) {
      setError(`Markdown 正文不能超过 ${libraryUploadSizeLimit / 1024} KB。`)
      return
    }
    if (attempt.current?.name !== fileName || attempt.current.markdown !== markdown) {
      attempt.current = { name: fileName, markdown, key: crypto.randomUUID() }
    }
    setBusy(true)
    setError('')
    try {
      await libraryApi.add({ kind: 'upload', sourceId, name: fileName, contentBase64: encodeLibraryBytes(bytes) }, attempt.current.key)
      created()
    } catch (failure) {
      setError(errorText(failure, '保存页面失败'))
    } finally { setBusy(false) }
  }

  return <Modal title="添加页面" className="library-page-editor" close={close} dismissible={!busy}>
    <form className="library-form" onSubmit={(event) => void save(event)}>
      <label>文件名<input autoFocus required maxLength={maxFileNameLength} placeholder="会议纪要.md" disabled={busy}
        value={name} onChange={(event) => { setName(event.target.value); setError('') }} /></label>
      <label>Markdown 正文<textarea required rows={10} disabled={busy} value={markdown}
        onChange={(event) => { setMarkdown(event.target.value); setError('') }} /></label>
      {error && <p className="library-error" role="alert">{error}</p>}
      <div className="modal-footer library-actions">
        <button type="button" className="library-button" onClick={close} disabled={busy}>取消</button>
        <button type="submit" className="solid-button" disabled={busy || !canSave}>{busy ? '正在保存…' : '保存'}</button>
      </div>
    </form>
  </Modal>
}
