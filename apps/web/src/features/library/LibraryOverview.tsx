import { lazy, Suspense, useCallback, useMemo, useState, type FormEvent } from 'react'
import { ChevronDown, PencilLine } from 'lucide-react'
import type { LibraryItem, LibrarySpace } from '@agent-server/protocol'
import { ApiError, errorText } from '../../api/client'
import { useProjectRequest } from '../projects/queries'
import { libraryApi } from './api'
import { libraryItemUrl, libraryReferenceIds } from './model'

const LibraryMarkdown = lazy(() => import('./LibraryMarkdown').then((module) => ({ default: module.LibraryMarkdown })))

type Overview = LibrarySpace['overview']
type Editor = { markdown: string; revision: number; preview: boolean }

export function LibraryOverview({ space, items, openItem }: { space: LibrarySpace; items: LibraryItem[]; openItem: (id: string) => void }) {
  const [saved, setSaved] = useState<Overview>()
  const [editor, setEditor] = useState<Editor>()
  const [expanded, setExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState<Overview>()
  const overview = saved && saved.revision >= space.overview.revision ? saved : space.overview
  const blocks = overview.markdown.trim().split(/\n\s*\n/)
  const excerpt = blocks.slice(0, 2).join('\n\n')
  const long = blocks.length > 2 || excerpt.length > 240
  const firstBlock = blocks[0] ?? ''
  const condensed = excerpt.length <= 240 ? excerpt : firstBlock.length <= 240 ? firstBlock : ''
  const shown = expanded || !long ? overview.markdown : condensed
  const rendered = editor?.preview ? editor.markdown : editor ? '' : shown
  const local = useMemo(() => Object.fromEntries(items.map((item) => [item.id, item.name])), [items])
  const remoteIds = JSON.stringify(libraryReferenceIds(rendered).filter((id) => !Object.hasOwn(local, id)))
  const loadLabels = useCallback(async (signal: AbortSignal) => {
    const ids = JSON.parse(remoteIds) as string[]
    const entries: Array<[string, string]> = []
    for (let offset = 0; offset < ids.length && !signal.aborted; offset += 5) {
      const group = ids.slice(offset, offset + 5)
      const result = await Promise.allSettled(group.map((id) => libraryApi.item(id, signal)))
      for (const [index, entry] of result.entries()) {
        if (entry.status === 'fulfilled' && entry.value.spaceIds.includes(space.id)) entries.push([group[index]!, entry.value.name])
      }
    }
    return Object.fromEntries(entries)
  }, [remoteIds, space.id])
  const labels = useProjectRequest(loadLabels, '加载资料引用失败', overview.revision, remoteIds !== '[]')
  const content = rendered.trim() && <Suspense fallback={<p className="library-context" role="status">正在加载概览…</p>}>
    <LibraryMarkdown markdown={rendered} labels={{ ...labels.data, ...local }} onOpenItem={openItem} />
  </Suspense>

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!editor || busy) return
    setBusy(true)
    setError('')
    setConflict(undefined)
    try {
      const result = await libraryApi.overview(space.id, { markdown: editor.markdown, revision: editor.revision })
      setSaved(result.overview)
      setEditor(undefined)
    } catch (failure) {
      setError(errorText(failure, '保存概览失败'))
      if (failure instanceof ApiError && (failure.status === 409 || failure.status === 412)) {
        try { setConflict((await libraryApi.space(space.id)).overview) }
        catch { /* Keep the draft available for another save attempt. */ }
      }
    } finally { setBusy(false) }
  }

  return <section className="library-overview" aria-labelledby="library-overview-heading">
    <div className="library-overview-head"><h2 id="library-overview-heading">概览</h2>
      {!editor && <div className="library-actions">
        {space.role === 'owner' && <button type="button" className="library-button" onClick={() => {
          setError('')
          setConflict(undefined)
          setEditor({ ...overview, preview: false })
        }}><PencilLine size={15} />{overview.markdown.trim() ? '编辑概览' : '填写概览'}</button>}
        {long && <button type="button" className="library-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <ChevronDown size={16} />{expanded ? '收起概览' : '展开概览'}</button>}
      </div>}
    </div>
    {editor && <form className="library-overview-editor" onSubmit={(event) => void save(event)}>
      <div className="library-actions">
        <button className="library-button" type="button" aria-pressed={!editor.preview} onClick={() => setEditor({ ...editor, preview: false })}>Markdown 源码</button>
        <button className="library-button" type="button" aria-pressed={editor.preview} onClick={() => setEditor({ ...editor, preview: true })}>预览</button>
        {!editor.preview && items.length > 0 && <select aria-label="插入资料链接" value="" onChange={(event) => {
          if (!event.target.value) return
          const suffix = `[资料](${libraryItemUrl(event.target.value)})`
          setEditor({ ...editor, markdown: [editor.markdown.trimEnd(), suffix].filter(Boolean).join('\n\n') })
        }}><option value="">插入资料链接</option>{items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>}
      </div>
      {!editor.preview && <textarea autoFocus aria-label="概览 Markdown 源码" rows={6} maxLength={16_000} disabled={busy}
        value={editor.markdown} onChange={(event) => setEditor({ ...editor, markdown: event.target.value })} />}
      {editor.preview && !rendered.trim() && <p className="library-context">概览为空</p>}
      {error && <p className="library-error" role="alert">{error}</p>}
      {conflict && <div className="library-actions"><button className="library-button" type="button" onClick={() => {
        setSaved(conflict)
        setEditor({ ...editor, revision: conflict.revision })
        setConflict(undefined)
        setError('')
      }}>保留草稿并基于最新版本继续编辑</button></div>}
      {content}
      <div className="library-actions library-form-footer">
        <button type="button" className="library-button" disabled={busy} onClick={() => setEditor(undefined)}>取消</button>
        <button type="submit" className="solid-button" disabled={busy || editor.markdown.length > 16_000}>{busy ? '正在保存…' : '保存概览'}</button>
      </div>
    </form>}
    {!editor && content}
    {!editor && !overview.markdown.trim() && space.role !== 'owner' && <p className="library-context">暂无概览</p>}
  </section>
}
