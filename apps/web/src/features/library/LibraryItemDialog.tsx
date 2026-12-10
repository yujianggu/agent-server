import { useCallback, useEffect, useState } from 'react'
import { Download, ExternalLink, FolderInput, Link2, MessageSquare, ScanText } from 'lucide-react'
import type { LibraryItem, LibrarySource, LibrarySpace } from '@agent-server/protocol'
import { api, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'
import { libraryApi } from './api'
import { libraryFileTypes } from './model'

export function LibraryItemDialog({ id, sources, space, close, changed, onChat, resolved }: {
  id: string
  sources: LibrarySource[]
  space?: LibrarySpace
  close: () => void
  changed: () => void
  onChat: (item: LibraryItem) => void
  resolved?: (id: string) => void
}) {
  const load = useCallback((signal: AbortSignal) => libraryApi.item(id, signal), [id])
  const request = useProjectRequest(load, '加载资料失败')
  const item = request.data
  const canonicalId = item?.id
  useEffect(() => {
    if (canonicalId && canonicalId !== id) resolved?.(canonicalId)
  }, [canonicalId, id, resolved])
  const source = sources.find((entry) => entry.id === item?.sourceId)
  return <Modal title={item?.name ?? '资料详情'} close={close}>
    <ProjectStatus error={request.error} loading={request.loading && !item} reload={request.reload} label="正在读取资料…" />
    {item && <LibraryItemActions item={item} source={source} space={space} onChat={() => { close(); onChat(item) }} onChange={() => {
      request.reload()
      changed()
    }} />}
  </Modal>
}

function LibraryItemActions({ item, source, space, onChat, onChange }: {
  item: LibraryItem
  source?: LibrarySource
  space?: LibrarySpace
  onChat: () => void
  onChange: () => void
}) {
  const [preview, setPreview] = useState(false)
  const [placing, setPlacing] = useState(false)
  const [linking, setLinking] = useState(false)
  const [target, setTarget] = useState('')
  const [projectId, setProjectId] = useState('')
  const [linkedProject, setLinkedProject] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback((signal: AbortSignal) => libraryApi.preview(item.id, signal), [item.id])
  const contents = useProjectRequest(load, '读取原文失败', 0, preview)
  const projects = useProjectRequest(api.projects, '加载项目失败', 0, linking)
  const from = space?.role === 'owner' && item.spaceIds.includes(space.id) ? space.id : undefined
  const targets = source?.spaces.filter((entry) => entry.role === 'owner' && !item.spaceIds.includes(entry.id)) ?? []
  const canPlace = !!from || targets.length > 0

  async function move() {
    if (!target || busy) return
    setBusy(true)
    setError('')
    try {
      await libraryApi.place(item.id, target === 'unassigned' ? null : target, from)
      onChange()
      setPlacing(false)
      setTarget('')
    } catch (failure) { setError(errorText(failure, '更新资料归属失败')) }
    finally { setBusy(false) }
  }

  async function download() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const url = URL.createObjectURL(await libraryApi.download(item.id))
      const link = document.createElement('a')
      link.href = url
      link.download = item.name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (failure) { setError(errorText(failure, '下载资料失败')) }
    finally { setBusy(false) }
  }

  async function linkProject() {
    if (!projectId || busy) return
    setBusy(true)
    setError('')
    try {
      await api.linkProjectFile(projectId, item.id)
      setLinkedProject(projects.data?.find((project) => project.id === projectId)?.name ?? '')
      setProjectId('')
      setLinking(false)
    } catch (failure) { setError(errorText(failure, '关联项目失败')) }
    finally { setBusy(false) }
  }

  const placements = source?.spaces.filter((entry) => item.spaceIds.includes(entry.id)).map((entry) => entry.name)
  return <>
    <dl className="conversation-info library-item-meta">
      <div><dt>存储空间</dt><dd>{source?.name ?? '资料空间'}</dd></div>
      <div><dt>资料空间</dt><dd>{placements?.length ? placements.join('、') : '未归类'}</dd></div>
      <div><dt>类型</dt><dd>{libraryFileTypes[item.type]}</dd></div>
    </dl>
    {preview && <div className="library-item-preview">
      <ProjectStatus error={contents.error} loading={contents.loading && !contents.data} reload={contents.reload} label="正在读取原文…" />
      {contents.data && <pre>{contents.data.text || '文件内容为空'}</pre>}
    </div>}
    {placing && <div className="library-place-actions">
      <select aria-label="目标资料空间" value={target} onChange={(event) => setTarget(event.target.value)}>
        <option value="">选择资料空间</option>
        {from && <option value="unassigned">移出当前空间</option>}
        {targets.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select>
      <button type="button" className="solid-button" disabled={!target || busy} onClick={() => void move()}>保存归属</button>
    </div>}
    {linking && <>
      <ProjectStatus error={projects.error} loading={projects.loading && !projects.data} reload={projects.reload} label="正在加载项目…" />
      {projects.data && <div className="library-place-actions"><select aria-label="选择要关联的项目" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
        <option value="">选择项目</option>{projects.data.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select><button type="button" className="solid-button" disabled={!projectId || busy} onClick={() => void linkProject()}>保存关联</button></div>}
      {projects.data?.length === 0 && <p className="library-context">还没有可关联的项目</p>}
    </>}
    {linkedProject && <p className="library-context" role="status">已关联到项目「{linkedProject}」</p>}
    {error && <p className="library-error" role="alert">{error}</p>}
    <div className="modal-footer library-actions">
      {item.canPreview && <button type="button" className="library-button" aria-expanded={preview} onClick={() => setPreview(!preview)}>
        <ScanText size={16} />{preview ? '收起预览' : '预览原文'}</button>}
      {item.sourceUrl ? <a className="library-button" target="_blank" rel="noopener noreferrer" href={item.sourceUrl} onClick={() => {
        void libraryApi.openOriginal(item.id).catch((failure: unknown) => setError(errorText(failure, '记录打开原文失败')))
      }}><ExternalLink size={16} />打开原文</a>
        : <button type="button" className="library-button" disabled={busy} onClick={() => void download()}><Download size={16} />下载</button>}
      {canPlace && <button type="button" className="library-button" aria-expanded={placing} onClick={() => setPlacing(!placing)}>
        <FolderInput size={16} />{from ? '移动到资料空间' : '添加到资料空间'}</button>}
      <button type="button" className="library-button" aria-expanded={linking} onClick={() => setLinking(!linking)}><Link2 size={16} />关联到项目</button>
      {item.canUseInChat && item.versionId && <button type="button" className="solid-button" onClick={onChat}><MessageSquare size={16} />在聊天中使用</button>}
    </div>
  </>
}
