import { useCallback, useRef, useState, type FormEvent } from 'react'
import { Database, ExternalLink, File, FilePlus, Link2, Upload } from 'lucide-react'
import {
  libraryUploadExtensions, libraryUploadExtensionsFor, libraryUploadFormat,
  type AddLibraryItemInput, type LibraryItemType, type LibraryObjects, type LibrarySource, type LibrarySpaceSummary,
} from '@agent-server/protocol'
import { errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectPages, useProjectRequest } from '../projects/queries'
import { libraryApi } from './api'
import { encodeLibraryBytes, libraryFileTypes } from './model'

type AddProps = {
  sources: LibrarySource[]; sourceId?: string; space?: LibrarySpaceSummary; uploadTypes?: readonly LibraryItemType[]
  close: () => void; added: () => void
}

async function uploadInput(file: File, acceptedExtensions: readonly string[]) {
  const format = libraryUploadFormat(file.name)
  if (!format) throw new Error('此文件格式暂不可上传')
  if (!acceptedExtensions.includes(format.extension)) throw new Error('请选择当前分类支持的文件格式')
  if (!file.size || file.size > format.maxBytes) {
    const sizeLabel = format.canRead ? `${format.maxBytes / 1024} KB` : `${format.maxBytes / (1024 * 1024)} MB`
    throw new Error(`请选择不超过 ${sizeLabel} 的非空文件`)
  }
  return encodeLibraryBytes(new Uint8Array(await file.arrayBuffer()))
}

export function AddLibraryItem({ sources, sourceId, space, uploadTypes, close, added }: AddProps) {
  const [selectedId, selectSource] = useState(sourceId)
  const source = sources.find((entry) => entry.id === selectedId)
  const targetSpace = space?.sourceId === selectedId ? space : undefined
  const [busy, setBusy] = useState(false)
  return <Modal title="添加资料" close={() => { if (!busy) close() }}>
    {source ? <AddBySource source={source} space={targetSpace} uploadTypes={uploadTypes} busy={busy} setBusy={setBusy}
      added={added} close={close} /> : <div className="dialog-results">
      {sources.map((candidate) => {
        const Icon = candidate.kind === 'model' ? Upload : candidate.kind === 'feishu' ? Link2 : Database
        const label = candidate.kind === 'model' ? '上传到模型存储空间' : candidate.kind === 'feishu' ? '添加飞书文档' : '从百度智能云 BOS 选择'
        return <button key={candidate.id} type="button" className="dialog-option" onClick={() => selectSource(candidate.id)}>
          <Icon size={18} /><span>{label}</span>
        </button>
      })}
    </div>}
  </Modal>
}

function AddBySource({ source, space, uploadTypes, added, close, busy, setBusy }: {
  source: LibrarySource; space?: LibrarySpaceSummary; uploadTypes?: readonly LibraryItemType[]
  added: () => void; close: () => void; busy: boolean; setBusy: (busy: boolean) => void
}) {
  const [destination, setDestination] = useState(space?.id ?? '')
  const spaces = space && !source.spaces.some((entry) => entry.id === space.id) ? [...source.spaces, space] : source.spaces
  const [file, setFile] = useState<File>()
  const [link, setLink] = useState('')
  const [object, setObject] = useState<LibraryObjects['items'][number]>()
  const [error, setError] = useState('')
  const attempt = useRef<{ request: string; key: string } | null>(null)
  const acceptedExtensions = uploadTypes ? libraryUploadExtensionsFor(uploadTypes) : libraryUploadExtensions
  const valid = source.kind === 'model' ? !!file : source.kind === 'feishu' ? !!link.trim() : !!object

  async function add(event: FormEvent) {
    event.preventDefault()
    if (!valid || busy) return
    setBusy(true)
    setError('')
    try {
      const target = { sourceId: source.id, spaceId: destination || undefined }
      let input: AddLibraryItemInput
      if (source.kind === 'model' && file) {
        let contentBase64: string
        try { contentBase64 = await uploadInput(file, acceptedExtensions) }
        catch (failure) { setError(failure instanceof Error ? failure.message : '读取文件失败'); return }
        input = { ...target, kind: 'upload', name: file.name, contentBase64 }
      } else if (source.kind === 'feishu') input = { ...target, kind: 'link', url: link.trim() }
      else if (object) input = { ...target, kind: 'external', key: object.key }
      else return
      const request = JSON.stringify(input)
      if (request !== attempt.current?.request) attempt.current = { request, key: crypto.randomUUID() }
      await libraryApi.add(input, attempt.current.key)
      added()
    } catch (failure) {
      setError(errorText(failure, '添加资料失败'))
    } finally { setBusy(false) }
  }

  return <form className="library-form" onSubmit={(event) => void add(event)}>
    <p className="library-context">{source.name}</p>
    {source.kind === 'model' && <>
      <label>选择文件<input type="file" required disabled={busy} accept={acceptedExtensions.join(',')} onChange={(event) => {
        setFile(event.target.files?.[0])
        setError('')
      }} /></label>
      {uploadTypes && <p className="library-context">支持 {acceptedExtensions.join('、')}</p>}
    </>}
    {source.kind === 'feishu' && <>
      <FeishuConnection />
      <label>飞书文档或多维表格链接<input type="url" required disabled={busy} maxLength={2048} value={link} onChange={(event) => setLink(event.target.value)} placeholder="https://…feishu.cn/docx/…" /></label>
    </>}
    {source.kind === 'bos' && <BosObjects sourceId={source.id} selected={object?.key} onSelect={setObject} />}
    <label>资料空间<select value={destination} disabled={busy} onChange={(event) => setDestination(event.target.value)}>
      <option value="">未归类</option>{spaces.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
    </select></label>
    {error && <p className="library-error" role="alert">{error}</p>}
    <div className="modal-footer library-actions"><button type="button" className="library-button" onClick={close} disabled={busy}>取消</button>
      <button type="submit" className="solid-button" disabled={busy || !valid}><FilePlus size={16} />{busy ? '正在添加…' : '添加资料'}</button>
    </div>
  </form>
}

function FeishuConnection() {
  const load = useCallback((signal: AbortSignal) => libraryApi.feishuStatus(signal), [])
  const status = useProjectRequest(load, '读取飞书连接状态失败')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (status.data === true) return <p className="library-context">飞书身份已连接</p>
  if (status.loading) return null
  async function connect() {
    setBusy(true)
    setError('')
    try { window.location.assign(await libraryApi.authorizeFeishu()) }
    catch (failure) { setError(errorText(failure, '无法连接飞书')); setBusy(false) }
  }
  return <div className="library-feishu-actions">
    <button className="library-button" type="button" disabled={busy} onClick={() => void connect()}><ExternalLink size={15} />连接飞书</button>
    {error && <p className="library-error" role="alert">{error}</p>}
  </div>
}

function BosObjects({ sourceId, selected, onSelect }: { sourceId: string; selected?: string; onSelect: (item: LibraryObjects['items'][number]) => void }) {
  const load = useCallback((cursor: string | undefined, signal: AbortSignal) => libraryApi.objects(sourceId, { cursor }, signal), [sourceId])
  const result = useProjectPages(load, '加载 BOS 文件失败')
  return <section aria-label="选择 BOS 文件">
    <ProjectStatus error={result.error} loading={result.loading && !result.page} reload={result.reload} label="正在加载 BOS 文件…" />
    {result.page && <div className="dialog-results">
      {result.page.items.map((item) => <button type="button" key={item.key} className="dialog-option" aria-pressed={selected === item.key}
        onClick={() => onSelect(item)}><File size={16} /><span>{item.name}</span><small>{libraryFileTypes[item.type]}</small></button>)}
      {result.page.items.length === 0 && <p className="dialog-status">没有可选的 BOS 文件</p>}
    </div>}
    {result.moreError && <p className="library-error" role="alert">{result.moreError}</p>}
    {result.page?.nextCursor && <button type="button" className="library-button" disabled={result.moreLoading} onClick={() => void result.loadMore()}>
      {result.moreLoading ? '正在加载…' : '加载更多'}
    </button>}
  </section>
}
