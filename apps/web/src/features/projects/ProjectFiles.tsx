import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, FileText, Plus, Search } from 'lucide-react'
import type { LibraryFile, Page, ProjectFile, ProjectFilePreview } from '@agent-server/protocol'
import { api, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { libraryApi } from '../library/api'
import { useProjectPages, useProjectRequest } from './queries'
import { ProjectStatus } from './ProjectStatus'

export function ProjectFiles({ id, startChat }: { id: string; startChat: (file: ProjectFilePreview) => void }) {
  const load = useCallback((signal: AbortSignal) => api.projectFiles(id, signal), [id])
  const request = useProjectRequest(load, '项目资料加载失败')
  const [linkOpen, setLinkOpen] = useState(false)
  const [preview, setPreview] = useState<ProjectFile>()

  return <section aria-labelledby="project-files-heading">
    <div className="project-section-header">
      <h2 id="project-files-heading">已关联资料</h2>
      {request.data?.available && <button className="solid-button project-button" type="button" disabled={request.loading} onClick={() => setLinkOpen(true)}>
        <Plus size={17} />关联资料
      </button>}
    </div>
    <ProjectStatus error={request.error} loading={!request.data && request.loading} reload={request.reload} label="正在加载项目资料…" />
    {request.data && (request.data.items.length ? <ul className="project-list">
      {request.data.items.map((file) => <li key={file.id}>
        <button type="button" className="project-list-row" onClick={() => setPreview(file)}>
          <FileText size={19} /><span className="project-list-label"><strong>{file.name}</strong></span><ChevronRight size={17} aria-hidden="true" />
        </button>
      </li>)}
    </ul> : <div className="project-empty"><p>{request.data.available ? '项目中还没有关联资料。' : '当前工作区未启用资料库。'}</p></div>)}
    {linkOpen && request.data && <LinkFileDialog id={id} linked={request.data.items}
      catalogAvailable={request.data.catalogAvailable ?? false} legacyAvailable={request.data.legacyAvailable ?? request.data.available}
      close={() => setLinkOpen(false)}
      linkedFile={() => { setLinkOpen(false); request.reload() }} />}
    {preview && <FilePreview id={id} file={preview} close={() => setPreview(undefined)} startChat={(file) => {
      setPreview(undefined)
      startChat(file)
    }} />}
  </section>
}

function LinkFileDialog({ id, linked, catalogAvailable, legacyAvailable, close, linkedFile }: {
  id: string
  linked: LibraryFile[]
  catalogAvailable: boolean
  legacyAvailable: boolean
  close: () => void
  linkedFile: () => void
}) {
  const [query, setQuery] = useState('')
  const [term, setTerm] = useState('')
  const [linking, setLinking] = useState('')
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => {
    const timer = setTimeout(() => setTerm(query.trim()), 150)
    return () => clearTimeout(timer)
  }, [query])

  const loadCatalog = useCallback((cursor: string | undefined, signal: AbortSignal) => libraryApi.items({ q: term, cursor }, signal), [term])
  const loadLegacy = useCallback((cursor: string | undefined, signal: AbortSignal) => api.library(term, cursor, signal), [term])
  const linkedIds = new Set(linked.map((file) => file.id))
  const current = term === query.trim()

  async function select(file: LibraryFile) {
    if (linking) return
    setLinking(file.id)
    setError('')
    try {
      await api.linkProjectFile(id, file.id)
      linkedFile()
    } catch (failure) {
      setError(errorText(failure, '关联项目资料失败'))
    } finally {
      setLinking('')
    }
  }

  return <Modal title="关联项目资料" close={() => { if (!linking) close() }}>
    <label className="search-field">
      <Search size={18} />
      <input ref={input} value={query} onChange={(event) => setQuery(event.target.value)}
        aria-label="搜索资料" placeholder="输入文件名" maxLength={120} />
    </label>
    <div className="dialog-results" aria-busy={!current || !!linking}>
      {!current && <p className="dialog-status" role="status">正在加载资料…</p>}
      {current && catalogAvailable && <LinkFileOptions label={legacyAvailable ? '资料空间' : undefined}
        load={loadCatalog} linkedIds={linkedIds} linking={linking} select={select} />}
      {current && legacyAvailable && <LinkFileOptions label={catalogAvailable ? '本地资料库' : undefined}
        load={loadLegacy} linkedIds={linkedIds} linking={linking} select={select} />}
    </div>
    {error && <p className="project-mutation-error" role="alert">{error}</p>}
  </Modal>
}

function LinkFileOptions({ label, load, linkedIds, linking, select }: {
  label?: string
  load: (cursor: string | undefined, signal: AbortSignal) => Promise<Page<LibraryFile>>
  linkedIds: ReadonlySet<string>
  linking: string
  select: (file: LibraryFile) => Promise<void>
}) {
  const result = useProjectPages(load, '资料列表加载失败')
  return <div aria-label={label} aria-busy={result.loading}>
    {label && <h3 className="dialog-status">{label}</h3>}
    <ProjectStatus error={result.error} loading={!result.page && result.loading} reload={result.reload} label="正在加载资料…" />
    {result.page?.items.map((file) => {
      const alreadyLinked = linkedIds.has(file.id)
      return <button key={file.id} type="button" className="dialog-option project-file-option"
        disabled={alreadyLinked || !!linking} onClick={() => void select(file)}>
        <FileText size={17} /><span>{file.name}</span>
        {alreadyLinked && <><Check size={15} /><small>已关联</small></>}
        {linking === file.id && <small>正在关联…</small>}
      </button>
    })}
    {result.page?.items.length === 0 && <p className="dialog-status">没有找到文件</p>}
    {result.moreError && <p className="project-mutation-error" role="alert">{result.moreError}</p>}
    {result.page?.nextCursor && <button className="text-button" type="button" disabled={result.moreLoading || !!linking}
      onClick={() => void result.loadMore()}>{result.moreLoading ? '正在加载…' : result.moreError ? '重试' : '加载更多'}</button>}
  </div>
}

function FilePreview({ id, file, close, startChat }: {
  id: string
  file: ProjectFile
  close: () => void
  startChat: (file: ProjectFilePreview) => void
}) {
  const load = useCallback((signal: AbortSignal) => api.projectFile(id, file.id, signal), [id, file.id])
  const request = useProjectRequest(load, '资料预览加载失败')
  const preview = request.data
  const canChat = preview && (preview.kind !== 'catalog' || (preview.canUseInChat && preview.versionId))
  const sourceUrl = preview?.sourceUrl
  return <Modal title={preview?.name ?? file.name} close={close}>
    <div className="project-preview-content">
      <ProjectStatus error={request.error} loading={!preview && request.loading} reload={request.reload} label="正在打开资料…" />
      {preview && (preview.canPreview === false
        ? <p className="dialog-status">此资料暂无可用预览。</p>
        : <pre className="project-file-preview" tabIndex={0} aria-label="资料内容">{preview.text || '文件内容为空。'}</pre>)}
      {(sourceUrl || canChat) && <div className="modal-footer">
        {sourceUrl && <a className="text-button" href={sourceUrl} target="_blank" rel="noreferrer">打开原文</a>}
        {canChat && <button className="solid-button project-button" type="button" onClick={() => startChat(preview)}>围绕此资料提问</button>}
      </div>}
    </div>
  </Modal>
}
