import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  businessDashboardCreateReportInputSchema, businessDashboardFolderInputSchema, businessDashboardFolderSchema,
  businessDashboardReportInputSchema, businessDashboardReportSchema,
  type BusinessDashboardDirectoryFolder, type BusinessDashboardFolder, type BusinessDashboardReport,
} from '@agent-server/protocol'
import { currentSessionRevision, errorText, request, write } from '../../api/client'
import { Modal } from '../../app/Modal'
import { businessDashboardUrl } from './routes'

const removedSchema = businessDashboardFolderSchema.pick({ id: true })

export type DashboardEdit =
  | { type: 'folder'; folder?: BusinessDashboardFolder; continueToReport?: true }
  | { type: 'report'; folderId?: string; report?: BusinessDashboardReport }
  | { type: 'delete'; id: string; resource: 'folders' | 'reports'; name: string }

export function DashboardEditor({ edit, folders, close, saved }: {
  edit: DashboardEdit
  folders: BusinessDashboardDirectoryFolder[]
  close: () => void
  saved: (folder?: BusinessDashboardFolder) => void
}) {
  const [name, setName] = useState(edit.type === 'folder' ? edit.folder?.name ?? '' : edit.type === 'report' ? edit.report?.name ?? '' : edit.name)
  const [folderId, setFolderId] = useState(edit.type === 'report' ? edit.folderId ?? '' : '')
  const [embedUrl, setEmbedUrl] = useState(edit.type === 'report' ? edit.report?.embedUrl ?? '' : '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortController>(null)
  const creation = useRef<{ payload: string; key: string }>(null)
  const urlHelp = useId()

  useEffect(() => () => active.current?.abort(), [])

  function saveRequest(input: object, id?: string) {
    if (id) return write(input, 'PUT')
    const payload = JSON.stringify(input)
    if (creation.current?.payload !== payload) creation.current = { payload, key: crypto.randomUUID() }
    return write(input, 'POST', creation.current.key)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (active.current) return
    const controller = new AbortController()
    const { signal } = controller
    const revision = currentSessionRevision()
    active.current = controller
    setBusy(true)
    setError('')
    let savedFolder: BusinessDashboardFolder | undefined
    try {
      const base = businessDashboardUrl()
      if (edit.type === 'delete') {
        await request(base + '/' + edit.resource + '/' + edit.id, removedSchema,
          { method: 'DELETE', signal })
      } else if (edit.type === 'folder') {
        const input = businessDashboardFolderInputSchema.safeParse({ name })
        if (!input.success) { setError('请输入目录名称。'); return }
        const path = base + '/folders' + (edit.folder ? '/' + edit.folder.id : '')
        savedFolder = await request(path, businessDashboardFolderSchema, { ...saveRequest(input.data, edit.folder?.id), signal })
      } else {
        const schema = edit.report ? businessDashboardReportInputSchema : businessDashboardCreateReportInputSchema
        const input = schema.safeParse({ name, folderId: folderId || undefined, embedUrl })
        if (!input.success || new URL(input.data.embedUrl).origin === window.location.origin) {
          setError('请检查看板名称和外部 HTTPS 嵌入地址。')
          return
        }
        const path = base + '/reports' + (edit.report ? '/' + edit.report.id : '')
        await request(path, businessDashboardReportSchema, { ...saveRequest(input.data, edit.report?.id), signal })
      }
      if (!signal.aborted && currentSessionRevision() === revision) saved(savedFolder)
    } catch (failure) {
      if (!signal.aborted && currentSessionRevision() === revision) setError(errorText(failure))
    } finally {
      active.current = null
      if (!signal.aborted) setBusy(false)
    }
  }

  const title = edit.type === 'folder' ? edit.folder ? '编辑目录' : '新建目录'
    : edit.type === 'report' ? edit.report ? '编辑看板' : '新建看板'
    : edit.resource === 'folders' ? '删除目录' : '删除看板'
  const deleting = edit.type === 'delete'
  return <Modal title={title} close={close} dismissible={!busy}>
    <form className="dashboard-form" onSubmit={submit}>
      {deleting ? <p>确定删除「{edit.name}」？</p> : <>
        {edit.type === 'folder' && edit.continueToReport && <p>先创建一个目录，用来存放新看板。</p>}
        <label>{edit.type === 'folder' ? '目录名称' : '看板名称'}
          <input autoFocus required maxLength={120} value={name} disabled={busy} onChange={event => setName(event.target.value)} />
        </label>
        {edit.type === 'report' && <>
          {folders.length > 0 ? <label>所属目录
            <select required value={folderId} disabled={busy} onChange={event => setFolderId(event.target.value)}>
              <option value="" disabled>请选择目录</option>
              {folders.map(folder => <option value={folder.id} key={folder.id}>{folder.name}</option>)}
            </select>
          </label> : <p>首个看板将保存到自动创建的「默认目录」。</p>}
          <label>嵌入地址
            <input type="url" required maxLength={2048} inputMode="url" autoComplete="off"
              value={embedUrl} disabled={busy} aria-describedby={urlHelp} onChange={event => setEmbedUrl(event.target.value)} />
          </label>
          <p className="dashboard-form-help" id={urlHelp}>填写报表平台提供的 HTTPS 嵌入链接。</p>
        </>}
      </>}
      {error && <p className="dashboard-form-error" role="alert">{error}</p>}
      <div className="dashboard-form-actions">
        <button type="button" className="dashboard-button" onClick={close} disabled={busy} autoFocus={deleting}>取消</button>
        <button type="submit" className={deleting ? 'dashboard-danger' : 'solid-button'} disabled={busy}>
          {busy ? '处理中…' : deleting ? '确认删除' : '保存'}
        </button>
      </div>
    </form>
  </Modal>
}
