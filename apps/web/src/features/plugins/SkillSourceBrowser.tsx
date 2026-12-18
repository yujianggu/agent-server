import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { Copy, FileText, Save } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { PluginStructurePanel } from './PluginStructurePanel'
import type { OpenPluginSkillDialog } from './PluginSkillDialog'
import { pluginEntryPath } from './plugin-sources'
import { SkillSourceTree } from './SkillSourceTree'
import type { SkillFileDraft } from './skill-source-drafts'
import { readSkillSourceText, skillEntryPath, type SkillSourceFile, type SkillSources } from './skill-sources'

const SkillCodeEditor = lazy(() => import('./SkillCodeEditor'))

const rasterTypes = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'],
  ['webp', 'image/webp'], ['avif', 'image/avif'],
])

function rasterType(file: SkillSourceFile) {
  return file.contents.type.startsWith('text/') ? undefined : rasterTypes.get(file.path.split('.').at(-1)?.toLowerCase() ?? '')
}

function SourceImage({ file, alt }: { file: SkillSourceFile; alt: string }) {
  const [image, setImage] = useState<{ file: SkillSourceFile; url: string }>()
  const [failed, setFailed] = useState<string>()
  useEffect(() => {
    const type = rasterType(file)
    if (!type) return
    const url = URL.createObjectURL(file.contents.slice(0, file.contents.size, type))
    setImage({ file, url })
    return () => URL.revokeObjectURL(url)
  }, [file])
  if (!image || image.file !== file) return <span role="status">正在载入图片…</span>
  if (failed === image.url) return <span role="status">无法预览此图片。</span>
  return <img className="skill-source-image" src={image.url} alt={alt} onError={() => setFailed(image.url)} />
}

function relativeReference(basePath: string, url: string) {
  if (!url || /^[/#?]/.test(url) || /[\\:]/.test(url)) return undefined
  const path = basePath.split('/').slice(0, -1)
  for (const part of url.split(/[?#]/, 1)[0]!.split('/')) {
    let name: string
    try { name = decodeURIComponent(part) } catch { return undefined }
    if (/[/\\:]/.test(name)) return undefined
    if (name === '..') {
      if (!path.length) return undefined
      path.pop()
    } else if (name && name !== '.') path.push(name)
  }
  return path.join('/')
}

function SkillMarkdown({ text, file, sources, onSelect }: {
  text: string; file: SkillSourceFile; sources: SkillSources; onSelect: (path: string) => void
}) {
  const body = file.path.split('/').at(-1) === skillEntryPath ? text.replace(/^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/, '') : text
  function skillLink(url?: string) {
    const relative = url && relativeReference(file.path, url)
    return relative ? sources.files.find(entry => entry.path === relative) : undefined
  }
  return <div className="skill-source-markdown">
    {body.trim() ? <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
      a: ({ href, children }) => {
        const target = skillLink(href)
        if (target) return <button type="button" className="skill-source-reference" onClick={() => onSelect(target.path)}>{children}</button>
        return href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>
      },
      img: ({ src, alt }) => {
        const target = skillLink(src)
        return target && rasterType(target) ? <SourceImage file={target} alt={alt ?? ''} /> : <span>{alt}</span>
      },
      h1: ({ children }) => <h3 className="skill-source-doc-title">{children}</h3>,
      h2: ({ children }) => <h4>{children}</h4>,
      h3: ({ children }) => <h5>{children}</h5>,
      h4: ({ children }) => <h6>{children}</h6>,
      table: ({ children }) => <div className="skill-source-table"><table>{children}</table></div>,
    }}>{body}</Markdown> : <p className="skill-source-muted">此文件暂无内容。</p>}
  </div>
}

type FileView = 'edit' | 'preview' | 'split'
const viewOptions: readonly [FileView, string][] = [['edit', '编辑'], ['preview', '预览'], ['split', '分屏']]

export function SkillSourceDraftRecovery({ draft }: { draft: SkillFileDraft }) {
  return <details className="skill-source-draft-recovery">
    <summary>查看本地草稿 · {draft.path}</summary>
    <pre className="skill-source-code">{draft.text}</pre>
  </details>
}

type ReaderProps = {
  saveNotice?: ReactNode
  sources: SkillSources; file: SkillSourceFile; disabled: boolean; autoFocus: boolean; readOnly?: boolean
  draft?: SkillFileDraft; draftsReady: boolean; draftPending: boolean; draftError?: string
  onSelect: (path: string) => void
  onDraftChange: (draft: SkillFileDraft, savedText: string) => void
  onSave: (draft: SkillFileDraft) => void
}

function FileReader({ sources, file, saveNotice, disabled, autoFocus, readOnly = false, draft, draftsReady, draftPending, draftError, onSelect, onDraftChange, onSave }: ReaderProps) {
  const [activeMode, setActiveMode] = useState<FileView>(readOnly ? 'preview' : 'edit')
  const [compare, setCompare] = useState(false)
  const [focusEditor, setFocusEditor] = useState(false)
  const [loaded, setLoaded] = useState<{ file: SkillSourceFile; text?: string; error?: string }>()
  const [submittedText, setSubmittedText] = useState<string>()
  const [copied, setCopied] = useState<{ text: string; ok: boolean }>()
  const raster = rasterType(file)
  const markdown = /\.(md|markdown)$/i.test(file.path)
  const current = loaded?.file === file ? loaded : undefined
  const saved = current?.text
  const unavailable = raster || (current && saved === undefined)
  // The local draft can disappear before the new file finishes decoding.
  const saving = submittedText !== undefined && (disabled || !current)
  const text = unavailable ? undefined : draft?.text ?? (saving ? submittedText : loaded?.text)
  const clipboard = copied?.text === text ? copied?.ok : undefined
  const conflicted = !!draft && saved !== undefined && draft.baseText !== saved && draft.text !== saved
  const comparing = compare && conflicted
  const dirty = !!draft && (saved === undefined || draft.text !== saved)
  const canSave = !!draft && draftsReady && saved !== undefined && dirty && !disabled && !readOnly && !conflicted
  const mode = markdown ? activeMode : 'edit'
  const status = !draftsReady ? '正在读取草稿…' : saving ? '正在保存…' : !dirty ? '已保存'
    : draftError ? '草稿暂存失败' : draftPending ? '正在暂存草稿…' : '草稿已暂存'

  useEffect(() => {
    if (!disabled && current) setSubmittedText(undefined)
  }, [disabled, current])

  useEffect(() => {
    if (raster) return
    let cancelled = false
    void readSkillSourceText(file).then(text => {
      if (!cancelled) setLoaded({ file, text })
    }, () => {
      if (!cancelled) setLoaded({ file, error: '无法读取此文件。' })
    })
    return () => { cancelled = true }
  }, [file, raster])

  async function copy(content: string) {
    try {
      await navigator.clipboard.writeText(content)
      setCopied({ text: content, ok: true })
    } catch {
      setCopied({ text: content, ok: false })
    }
  }

  function save() {
    if (!canSave || !draft) return
    setSubmittedText(draft.text)
    onSave(draft)
  }

  function change(value: string) {
    if (!disabled && draftsReady && saved !== undefined) {
      const baseText = dirty && draft ? draft.baseText : saved
      onDraftChange({ path: file.path, baseText, text: value }, saved)
    }
  }

  function showMode(next: FileView) {
    setCompare(false)
    setFocusEditor(next !== 'preview')
    setActiveMode(next)
  }

  const editor = text !== undefined && (readOnly ? <pre className="skill-source-code">{text}</pre>
    : <Suspense fallback={<p className="skill-source-muted" role="status">正在加载编辑器…</p>}>
    <SkillCodeEditor path={file.path} value={text} onChange={change} onSave={save}
      readOnly={disabled || !draftsReady || saved === undefined} autoFocus={(comparing || mode !== 'preview') && (autoFocus || focusEditor)} />
  </Suspense>)
  const preview = markdown && text !== undefined && <article className="skill-source-preview" aria-label="文件预览">
    <SkillMarkdown text={text} file={file} sources={sources} onSelect={onSelect} />
  </article>

  return <section className="skill-source-reader" aria-label="文档阅读区" onKeyDown={event => {
    if (!event.defaultPrevented && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      save()
    }
  }}>
    <div className="skill-source-toolbar">
      <div className="skill-source-breadcrumb"><FileText size={16} aria-hidden="true" />
        <span>{sources.root} <span aria-hidden="true">/</span></span><strong>{file.path}</strong>
      </div>
      <div className="skill-source-actions">
        {text !== undefined && <>
          {markdown && <div className="skill-source-switch" role="group" aria-label="查看方式">
            {viewOptions.filter(([value]) => !readOnly || value !== 'split').map(([value, label]) => <button key={value} type="button" data-mode={value}
              aria-pressed={mode === value && !comparing} onClick={() => showMode(value)}>{readOnly && value === 'edit' ? '源码' : label}</button>)}
          </div>}
          <button type="button" className="skill-source-button" onClick={() => void copy(text)}>
            <Copy size={15} aria-hidden="true" />{clipboard ? '已复制' : '复制'}
          </button>
          {!readOnly && <button type="button" className="skill-source-button solid-button" disabled={!canSave} onClick={save} aria-keyshortcuts="Control+s Meta+s">
            <Save size={15} aria-hidden="true" />保存文件
          </button>}
        </>}
      </div>
    </div>
    <div className="skill-source-reader-body">
      {saveNotice}
      {clipboard === false && <p role="alert" className="skill-error">无法复制，请在编辑器中选择所需内容。</p>}
      {current?.error && <p role="alert" className="skill-error">{current.error}</p>}
      {raster && <article aria-label="文件预览"><SourceImage file={file} alt={file.path.split('/').at(-1) ?? file.path} /></article>}
      {!raster && !current && text === undefined && <p role="status" className="skill-source-muted">正在读取文件…</p>}
      {current && !current.error && text === undefined && <p className="skill-source-muted">此文件不支持在线预览。</p>}
      {unavailable && draft && <SkillSourceDraftRecovery draft={draft} />}
      {text !== undefined && <>
        {!readOnly && <p className="skill-source-editor-status" role="status">{status}</p>}
        {conflicted && <div className="skill-source-conflict">
          <p role="alert">源文件已更新。草稿仍在，请比较版本后再保存。</p>
          <button type="button" className="skill-source-button" aria-expanded={compare} onClick={() => setCompare(value => !value)}>比较版本</button>
        </div>}
        <div className={comparing || mode === 'split' ? 'skill-source-panes' : undefined}>
          <section aria-label={readOnly ? '文件源码' : comparing ? '本地草稿' : '源码编辑'} hidden={!comparing && mode === 'preview'}>
            {comparing && <h3>本地草稿</h3>}{editor}
          </section>
          {comparing && <section aria-label="已保存版本"><h3>已保存版本</h3><pre className="skill-source-code">{saved}</pre>
            <button type="button" className="skill-source-button" disabled={disabled} onClick={() => {
              if (draft && saved !== undefined) onDraftChange({ ...draft, baseText: saved }, saved)
              showMode('edit')
            }}>以当前版本为基准</button>
          </section>}
          {!comparing && mode !== 'edit' && preview}
        </div>
      </>}
    </div>
  </section>
}

export function SkillSourceBrowser({ dirtyPaths, onCreate, onPluginEdit, authorView = !!onPluginEdit, ...reader }: ReaderProps & {
  authorView?: boolean
  onPluginEdit?: OpenPluginSkillDialog
  dirtyPaths: ReadonlySet<string>
  onCreate?: (directory: string, name: string, kind: 'file' | 'directory') => Promise<void>
}) {
  return <>
    {reader.sources.files.some(file => file.path === pluginEntryPath) && <PluginStructurePanel sources={reader.sources}
      disabled={reader.disabled || !reader.draftsReady} onSelect={reader.onSelect} edit={onPluginEdit} authorView={authorView} />}
    <div className="skill-source-layout">
      <SkillSourceTree sources={reader.sources} selected={reader.file.path} disabled={reader.disabled}
        dirtyPaths={dirtyPaths} onSelect={reader.onSelect} onCreate={onCreate} />
      <FileReader key={reader.file.path} {...reader} />
    </div>
  </>
}

const noEdits = () => {}
const noDrafts = new Set<string>()

export function ReadonlySkillSources({ sources, entryPath = skillEntryPath, initialPath, authorView }: {
  sources: SkillSources; entryPath?: string; initialPath?: string; authorView?: boolean
}) {
  const [selectedPath, setSelectedPath] = useState(initialPath)
  const file = sources.files.find(entry => entry.path === selectedPath)
    ?? sources.files.find(entry => entry.path === entryPath)
    ?? sources.files[0]
  if (!file) return <p className="skill-source-muted">暂无源文件。</p>
  return <SkillSourceBrowser sources={sources} file={file} readOnly disabled={false} autoFocus={false} authorView={authorView}
    draftsReady draftPending={false} dirtyPaths={noDrafts} onSelect={setSelectedPath} onDraftChange={noEdits} onSave={noEdits} />
}
