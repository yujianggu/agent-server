import { useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react'
import { FileText, Folder, FolderOpen, FolderPlus, Upload } from 'lucide-react'
import { Modal } from '../../app/Modal'
import { SkillSourceBrowser, SkillSourceDraftRecovery } from './SkillSourceBrowser'
import type { SkillFileDraft } from './skill-source-drafts'
import { importSkillArchive, initializeSkillSources, readSkillSourceText, skillEntryPath, standardSkillDirectories,
  withSkillSourceDirectory, withSkillSourceFile, type SkillSources } from './skill-sources'
import { useSkillSourceDrafts } from './useSkillSourceDrafts'
import './skill-source-workspace.css'

type PendingImport = { filename: string; next: SkillSources; base: SkillSources }

const directoryLabels = { agents: '代理配置', assets: '资源文件', references: '参考资料', scripts: '辅助脚本' }
const recommendedFiles = [[skillEntryPath, '技能入口'],
  ...standardSkillDirectories.map(path => [path + '/', directoryLabels[path]] as const), ['LICENSE.txt', '许可证']] as const

function EmptySources({ skillId }: { skillId: string }) {
  return <div className="skill-source-empty">
    <div className="skill-source-empty-intro">
      <span className="skill-source-empty-icon"><FolderOpen size={21} aria-hidden="true" /></span>
      <h3>暂无源文件</h3>
      <p>导入技能 ZIP，或初始化标准目录和基础文件。</p>
    </div>
    <div className="skill-source-example">
      <h3>推荐目录结构</h3>
      <div><FolderOpen size={15} aria-hidden="true" /><code>{skillId}/</code></div>
      <ul>{recommendedFiles.map(([path, label]) => {
        const Icon = path.endsWith('/') ? Folder : FileText
        return <li key={path}><Icon size={15} aria-hidden="true" /><code>{path}</code><span>{label}</span></li>
      })}</ul>
    </div>
  </div>
}

export type SkillSourceOperation = 'initialize' | 'import'

export function SkillSourceWorkspace({ workspaceKey, skillId, sources, summary, name, onSave }: {
  workspaceKey: string; skillId: string; sources: SkillSources; summary: string; name: string
  onSave: (next: SkillSources, operation?: SkillSourceOperation) => Promise<void>
}) {
  const labelId = useId()
  const upload = useRef<HTMLInputElement>(null)
  const running = useRef(false)
  const mounted = useRef(false)
  const latestSources = useRef(sources)
  const { drafts, ready: draftsReady, pending: draftPending, error: draftError, setDraft, clearDraft } = useSkillSourceDrafts(workspaceKey, skillId)
  const [selectedPath, setSelectedPath] = useState<string>()
  const [focusPath, setFocusPath] = useState<string>()
  const [importRevision, setImportRevision] = useState(0)
  const [pendingImport, setPendingImport] = useState<PendingImport>()
  const [busy, setBusy] = useState<'import' | 'initialize' | 'save' | 'create'>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const entry = sources.files.find(file => file.path === skillEntryPath)
  const file = sources.files.find(file => file.path === selectedPath) ?? entry ?? sources.files[0]
  const missingFileDrafts = [...drafts.values()].filter(draft => !sources.files.some(file => file.path === draft.path))

  useLayoutEffect(() => { latestSources.current = sources }, [sources])
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  async function perform(kind: NonNullable<typeof busy>, work: () => Promise<void>) {
    if (running.current) {
      if (kind === 'create') throw new Error('源文件正在保存，请稍候再试。')
      return
    }
    running.current = true
    setBusy(kind)
    setError('')
    setNotice('')
    try { await work() }
    catch (failure) {
      if (kind === 'create') throw failure
      if (mounted.current) setError(failure instanceof Error ? failure.message : '无法保存技能文件，请重试。')
    } finally {
      running.current = false
      if (mounted.current) setBusy(undefined)
    }
  }

  async function saveSources(base: SkillSources, next: SkillSources, message: string, path?: string, operation?: SkillSourceOperation) {
    if (!mounted.current) return false
    if (base !== latestSources.current) throw new Error('源文件已更新，请重新打开文件后重试。')
    await onSave(next, operation)
    if (!mounted.current) return false
    if (path !== undefined) setSelectedPath(path)
    setNotice(message)
    return true
  }

  function chooseArchive(event: ChangeEvent<HTMLInputElement>) {
    const archive = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!archive) return
    void perform('import', async () => {
      const next = await importSkillArchive(archive)
      if (!mounted.current) return
      if (sources.files.length) setPendingImport({ filename: archive.name, next, base: sources })
      else await saveArchive(sources, next)
    })
  }

  function confirmImport() {
    if (!pendingImport) return
    const { next, base } = pendingImport
    void perform('import', async () => {
      await saveArchive(base, next)
    })
  }

  async function saveArchive(base: SkillSources, next: SkillSources) {
    if (await saveSources(base, next, '技能压缩包已导入。', skillEntryPath, 'import')) {
      setFocusPath(undefined)
      setImportRevision(revision => revision + 1)
      setPendingImport(undefined)
    }
  }

  function initialize() {
    void perform('initialize', async () => {
      const next = initializeSkillSources(sources, summary, name)
      await saveSources(sources, next, '已创建标准目录、SKILL.md 和 LICENSE.txt。', skillEntryPath, 'initialize')
    })
  }

  async function createEntry(directory: string, name: string, kind: 'file' | 'directory') {
    const path = directory ? `${directory}/${name}` : name
    await perform('create', async () => {
      const next = kind === 'directory' ? withSkillSourceDirectory(sources, path) : withSkillSourceFile(sources, path, '')
      const filePath = kind === 'file' ? path : undefined
      if (await saveSources(sources, next, '已创建 ' + path, filePath)) setFocusPath(filePath)
    })
  }

  function changeDraft(next: SkillFileDraft, savedText: string) {
    if (next.text !== savedText) setDraft(next)
    else {
      const existing = drafts.get(next.path)
      if (existing) void clearDraft(existing).catch(() => {
        if (mounted.current) setError('无法清理本地草稿，请检查浏览器存储。')
      })
    }
  }

  function saveFile(draft: SkillFileDraft) {
    void perform('save', async () => {
      const base = latestSources.current
      const original = base.files.find(file => file.path === draft.path)
      if (!original || await readSkillSourceText(original) !== draft.baseText) {
        throw new Error('源文件已更新。草稿已保留，请比较版本后重试。')
      }
      const next = withSkillSourceFile(base, draft.path, draft.text, true)
      if (!await saveSources(base, next, '已保存 ' + draft.path)) return
      try { await clearDraft(draft) }
      catch { if (mounted.current) setError('文件已保存，但本地草稿未能清理。') }
    })
  }

  function closeDialog() {
    setError('')
    setPendingImport(undefined)
  }

  return <section className="skill-source-section" aria-labelledby={labelId}>
    <header className="skill-source-heading">
      <div><h2 id={labelId}>源文件</h2>{sources.files.length > 0 && <span>{sources.files.length} 个文件</span>}</div>
      <div className="skill-source-actions">
        <button type="button" className="skill-source-button solid-button" onClick={() => upload.current?.click()} disabled={!!busy}>
          <Upload size={16} aria-hidden="true" />{busy === 'import' && !pendingImport ? '正在导入…' : '导入 ZIP'}
        </button>
        <input ref={upload} type="file" hidden aria-label="选择技能 ZIP 压缩包" accept=".zip,application/zip" onChange={chooseArchive} disabled={!!busy} />
        {!sources.files.length && <button type="button" className="skill-source-button" onClick={initialize} disabled={!!busy}>
          <FolderPlus size={16} aria-hidden="true" />{busy === 'initialize' ? '正在初始化…' : '初始化 Skill'}
        </button>}
      </div>
    </header>
    {notice && <p role="status" className="skill-source-notice">{notice}</p>}
    {error && !pendingImport && <p role="alert" className="skill-source-notice skill-error">{error}</p>}
    {file ? <SkillSourceBrowser key={importRevision} sources={sources} file={file} disabled={!!busy}
      autoFocus={focusPath === file.path} draft={drafts.get(file.path)} draftsReady={draftsReady} draftPending={draftPending} draftError={draftError}
      dirtyPaths={new Set(drafts.keys())} onSelect={path => { setError(''); setFocusPath(undefined); setSelectedPath(path) }}
      onDraftChange={changeDraft} onSave={saveFile} onCreate={createEntry} /> : <EmptySources skillId={skillId} />}
    {missingFileDrafts.length > 0 && <section className="skill-source-detached-drafts" aria-label="缺少源文件的草稿">
      <h3>缺少源文件的草稿</h3>
      {missingFileDrafts.map(draft => <SkillSourceDraftRecovery key={draft.path} draft={draft} />)}
    </section>}
    {pendingImport && <Modal title="替换源文件" close={closeDialog} dismissible={!busy}>
      <div className="skill-source-replace">
        <p>将用 <strong>{pendingImport.filename}</strong> 替换当前技能的源文件。</p>
        {drafts.size > 0 && <p>本地草稿会保留。同名文件变更后需要比较版本。</p>}
        {error && <p role="alert" className="skill-error">{error}</p>}
      </div>
      <footer className="modal-footer skill-source-confirm-actions">
        <button type="button" className="skill-source-button" onClick={closeDialog} disabled={!!busy} autoFocus>取消</button>
        <button type="button" className="skill-source-button solid-button" onClick={confirmImport} disabled={!!busy}>
          {busy ? '正在替换…' : '确认替换'}
        </button>
      </footer>
    </Modal>}
  </section>
}
