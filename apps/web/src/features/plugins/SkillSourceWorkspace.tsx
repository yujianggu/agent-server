import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react'
import { FileText, Folder, FolderOpen, FolderPlus, Upload } from 'lucide-react'
import { ApiError } from '../../api/client'
import { Modal } from '../../app/Modal'
import { importPluginArchive, initializePluginSources, pluginEntryPath } from './plugin-sources'
import { SkillSourceBrowser, SkillSourceDraftRecovery } from './SkillSourceBrowser'
import type { SkillFileDraft } from './skill-source-drafts'
import { importSkillArchive, initializeSkillSources, readSkillSourceText, skillEntryPath, standardSkillDirectories,
  withSkillSourceDirectory, withSkillSourceFile, type SkillSources } from './skill-sources'
import { useSkillSourceDrafts } from './useSkillSourceDrafts'
import './skill-source-workspace.css'

type PendingImport = { filename: string; next: SkillSources; baseCommit: string | null; replacing: boolean; renameFrom?: string }

const directoryLabels = { agents: '代理配置', assets: '资源文件', references: '参考资料', scripts: '辅助脚本' }
const recommendedFiles = {
  skill: [[skillEntryPath, '技能入口'],
    ...standardSkillDirectories.map(path => [path + '/', directoryLabels[path]] as const), ['LICENSE.txt', '许可证']],
  plugin: [[pluginEntryPath, '插件清单'], ['skills/', '插件内的技能目录'], ['skills/<skill-id>/SKILL.md', '技能入口']],
} as const

function EmptySources({ skillId, kind }: { skillId: string; kind: 'skill' | 'plugin' }) {
  const noun = kind === 'plugin' ? '插件' : '技能'
  return <div className="skill-source-empty">
    <div className="skill-source-empty-intro">
      <span className="skill-source-empty-icon"><FolderOpen size={21} aria-hidden="true" /></span>
      <h3>暂无源文件</h3>
      <p>导入{noun} ZIP，或初始化标准目录和基础文件。</p>
    </div>
    <div className="skill-source-example">
      <h3>推荐目录结构</h3>
      <div><FolderOpen size={15} aria-hidden="true" /><code>{skillId}/</code></div>
      <ul>{recommendedFiles[kind].map(([path, label]) => {
        const Icon = path.endsWith('/') ? Folder : FileText
        return <li key={path}><Icon size={15} aria-hidden="true" /><code>{path}</code><span>{label}</span></li>
      })}</ul>
    </div>
  </div>
}

export type SkillSourceOperation = 'initialize' | 'import'

export function SkillSourceWorkspace({ workspaceKey, skillId, draftKey, sources, commit, summary, name, onSave, kind = 'skill' }: {
  workspaceKey: string; skillId: string; draftKey: string; sources: SkillSources; commit: string | null; summary: string; name: string
  onSave: (next: SkillSources, baseCommit: string | null, operation?: SkillSourceOperation, renameFrom?: string) => Promise<void>
  kind?: 'skill' | 'plugin'
}) {
  const plugin = kind === 'plugin'
  const noun = plugin ? '插件' : '技能'
  const entryPath = plugin ? pluginEntryPath : skillEntryPath
  const upload = useRef<HTMLInputElement>(null)
  const running = useRef(false)
  const mounted = useRef(false)
  const latestDraft = useRef({ sources, commit })
  const { drafts, ready: draftsReady, pending: draftPending, error: draftError, setDraft, clearDraft } =
    useSkillSourceDrafts(workspaceKey, draftKey)
  const [selectedPath, setSelectedPath] = useState<string>()
  const [focusPath, setFocusPath] = useState<string>()
  const [importRevision, setImportRevision] = useState(0)
  const [pendingImport, setPendingImport] = useState<PendingImport>()
  const [busy, setBusy] = useState<'import' | 'initialize' | 'save' | 'create'>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const entry = sources.files.find(file => file.path === entryPath)
  const file = sources.files.find(file => file.path === selectedPath) ?? entry ?? sources.files[0]
  const missingFileDrafts = [...drafts.values()].filter(draft => !sources.files.some(file => file.path === draft.path))

  useLayoutEffect(() => { latestDraft.current = { sources, commit } }, [sources, commit])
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
      if (mounted.current) setError(failure instanceof Error ? failure.message : `无法保存${noun}文件，请重试。`)
    } finally {
      running.current = false
      if (mounted.current) setBusy(undefined)
    }
  }

  async function saveSources(baseCommit: string | null, next: SkillSources, message: string, path?: string,
    operation?: SkillSourceOperation, renameFrom?: string) {
    if (!mounted.current) return false
    if (baseCommit !== latestDraft.current.commit) throw new Error('源文件已更新，请重新打开文件后重试。')
    await onSave(next, baseCommit, operation, renameFrom)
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
      const next = await (plugin ? importPluginArchive(archive, skillId) : importSkillArchive(archive))
      if (!mounted.current) return
      const replacing = sources.files.length > 0
      const candidate = { filename: archive.name, next, baseCommit: commit, replacing }
      if (plugin || replacing) setPendingImport(candidate)
      else await saveArchive(candidate)
    })
  }

  function confirmImport() {
    if (!pendingImport) return
    const candidate = pendingImport
    void perform('import', async () => {
      await saveArchive(candidate)
    })
  }

  async function saveArchive(candidate: PendingImport) {
    try {
      if (await saveSources(candidate.baseCommit, candidate.next, `${noun}压缩包已导入。`, entryPath, 'import', candidate.renameFrom)) {
        setFocusPath(undefined)
        setImportRevision(revision => revision + 1)
        setPendingImport(undefined)
      }
    } catch (failure) {
      if (plugin || !(failure instanceof ApiError) || failure.code !== 'SKILL_ENTRY_NAME_MISMATCH'
        || !failure.details?.importedSkillName || candidate.renameFrom === failure.details.importedSkillName) throw failure
      if (mounted.current) setPendingImport({ ...candidate, renameFrom: failure.details.importedSkillName })
    }
  }

  function initialize() {
    void perform('initialize', async () => {
      const next = (plugin ? initializePluginSources : initializeSkillSources)(sources, summary, name)
      const message = plugin ? '已创建插件清单与示例技能。' : '已创建标准目录、SKILL.md 和 LICENSE.txt。安装前请在 SKILL.md 的标题下补充技能说明并保存。'
      await saveSources(commit, next, message, entryPath, 'initialize')
    })
  }

  async function createEntry(directory: string, name: string, kind: 'file' | 'directory') {
    const path = directory ? `${directory}/${name}` : name
    await perform('create', async () => {
      const next = kind === 'directory' ? withSkillSourceDirectory(sources, path) : withSkillSourceFile(sources, path, '')
      const filePath = kind === 'file' ? path : undefined
      if (await saveSources(commit, next, '已创建 ' + path, filePath)) setFocusPath(filePath)
    })
  }

  async function savePluginChange(next: SkillSources, path: string, message: string) {
    if (!draftsReady || [...drafts.keys()].some(key => {
      const previous = sources.files.find(file => file.path === key)
      return !previous || !next.files.includes(previous)
    })) throw new Error('请先保存相关文件的修改，再调整内置技能。')
    await perform('create', async () => {
      if (await saveSources(commit, next, message, path)) setFocusPath(undefined)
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
      const { sources: base, commit: baseCommit } = latestDraft.current
      const original = base.files.find(file => file.path === draft.path)
      if (!original || await readSkillSourceText(original) !== draft.baseText) {
        throw new Error('源文件已更新。草稿已保留，请比较版本后重试。')
      }
      const next = withSkillSourceFile(base, draft.path, draft.text, true)
      if (!await saveSources(baseCommit, next, '已保存 ' + draft.path)) return
      try { await clearDraft(draft) }
      catch { if (mounted.current) setError('文件已保存，但本地草稿未能清理。') }
    })
  }

  function closeDialog() {
    setError('')
    setPendingImport(undefined)
  }

  return <>
    <div className="skill-source-actions skill-source-draft-actions">
      <button type="button" className="skill-source-button solid-button" onClick={() => upload.current?.click()} disabled={!!busy}>
        <Upload size={16} aria-hidden="true" />{busy === 'import' && !pendingImport ? '正在导入…' : '导入 ZIP'}
      </button>
      <input ref={upload} type="file" hidden aria-label={`选择${noun} ZIP 压缩包`} accept=".zip,application/zip" onChange={chooseArchive} disabled={!!busy} />
      {!sources.files.length && <button type="button" className="skill-source-button" onClick={initialize} disabled={!!busy}>
        <FolderPlus size={16} aria-hidden="true" />{busy === 'initialize' ? '正在初始化…' : plugin ? '初始化插件' : '初始化 Skill'}
      </button>}
    </div>
    <div>
      {notice && <p role="status" className="skill-source-notice">{notice}</p>}
      {error && !pendingImport && <p role="alert" className="skill-source-notice skill-error">{error}</p>}
      {file ? <SkillSourceBrowser key={importRevision} sources={sources} file={file} disabled={!!busy}
        autoFocus={focusPath === file.path} draft={drafts.get(file.path)} draftsReady={draftsReady} draftPending={draftPending} draftError={draftError}
        dirtyPaths={new Set(drafts.keys())} onSelect={path => { setError(''); setFocusPath(undefined); setSelectedPath(path) }}
        onPluginChange={plugin ? savePluginChange : undefined} onDraftChange={changeDraft} onSave={saveFile} onCreate={createEntry} /> : <EmptySources skillId={skillId} kind={kind} />}
      {missingFileDrafts.length > 0 && <section className="skill-source-detached-drafts" aria-label="缺少源文件的草稿">
        <h3>缺少源文件的草稿</h3>
        {missingFileDrafts.map(draft => <SkillSourceDraftRecovery key={draft.path} draft={draft} />)}
      </section>}
    </div>
    {pendingImport && <Modal title={pendingImport.replacing ? '替换源文件' : '导入源文件'} close={closeDialog} dismissible={!busy}>
      <div className="skill-source-replace">
        {pendingImport.replacing ? <p>将用 <strong>{pendingImport.filename}</strong> 替换当前{noun}的源文件。</p>
          : <p>将从 <strong>{pendingImport.filename}</strong> 导入 {pendingImport.next.files.length} 个源文件。</p>}
        {pendingImport.renameFrom && <p>ZIP 内的 <code>name</code> 是 <code>{pendingImport.renameFrom}</code>，
          平台代号是 <code>{skillId}</code>。确认后会将 <code>SKILL.md</code> 的 <code>name</code> 改为平台代号。</p>}
        {drafts.size > 0 && <p>本地草稿会保留。同名文件变更后需要比较版本。</p>}
        {error && <p role="alert" className="skill-error">{error}</p>}
      </div>
      <footer className="modal-footer skill-source-confirm-actions">
        <button type="button" className="skill-source-button" onClick={closeDialog} disabled={!!busy} autoFocus>取消</button>
        <button type="button" className="skill-source-button solid-button" onClick={confirmImport} disabled={!!busy}>
          {busy ? (pendingImport.replacing ? '正在替换…' : '正在导入…')
            : pendingImport.renameFrom ? `改为 ${skillId} 并导入` : pendingImport.replacing ? '确认替换' : '确认导入'}
        </button>
      </footer>
    </Modal>}
  </>
}
