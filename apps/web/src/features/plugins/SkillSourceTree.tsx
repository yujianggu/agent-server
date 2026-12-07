import { useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Check, ChevronDown, FileImage, FilePlus2, FileText, Folder, FolderOpen, FolderPlus, Plus, X } from 'lucide-react'
import { skillEntryPath, type SkillSourceFile, type SkillSources } from './skill-sources'
import './skill-source-tree.css'

type EntryKind = 'file' | 'directory'
type Creation = { directory: string; kind?: EntryKind }
type SourceTree = { directories: Map<string, SourceTree>; files: SkillSourceFile[] }

interface TreeProps {
  sources: SkillSources
  selected: string
  disabled: boolean
  dirtyPaths: ReadonlySet<string>
  onSelect: (path: string) => void
  onCreate?: (directory: string, name: string, kind: EntryKind) => Promise<void>
}

function createTree(sources: SkillSources) {
  const root: SourceTree = { directories: new Map(), files: [] }
  function directoryAt(parts: string[]) {
    let node = root
    for (const name of parts) {
      let child = node.directories.get(name)
      if (!child) {
        child = { directories: new Map(), files: [] }
        node.directories.set(name, child)
      }
      node = child
    }
    return node
  }
  for (const path of sources.directories ?? []) directoryAt(path.split('/'))
  for (const file of sources.files) directoryAt(file.path.split('/').slice(0, -1)).files.push(file)
  return root
}

function ancestors(path: string) {
  const parts = path.split('/').slice(0, -1)
  return ['', ...parts.map((_, index) => parts.slice(0, index + 1).join('/'))]
}

function CreateSourceName({ kind, disabled, onCreate, onCancel }: {
  kind: EntryKind; disabled: boolean; onCreate: (name: string) => Promise<void>; onCancel: () => void
}) {
  const errorId = useId()
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const label = kind === 'file' ? '文件名称' : '目录名称'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || pending.current) return
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim()
    if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) {
      setError(`请输入${label}，无需填写路径。`)
      return
    }
    pending.current = true
    setBusy(true)
    setError('')
    try { await onCreate(name) }
    catch (failure) { setError(failure instanceof Error ? failure.message : '创建失败，请重试。') }
    finally {
      pending.current = false
      setBusy(false)
    }
  }

  return <form className="skill-source-create" onSubmit={event => void submit(event)} onKeyDown={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && !pending.current) {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
  }}>
    <div className="skill-source-create-field">
      <input autoFocus name="name" aria-label={label} placeholder={label} maxLength={192} spellCheck={false}
        readOnly={disabled || busy} aria-invalid={!!error} aria-describedby={error ? errorId : undefined} />
      <button type="submit" aria-label="创建" title="创建" disabled={disabled || busy}><Check size={15} aria-hidden="true" /></button>
      <button type="button" aria-label="取消" title="取消" disabled={busy} onClick={onCancel}><X size={15} aria-hidden="true" /></button>
    </div>
    {error && <p id={errorId} role="alert" className="skill-error">{error}</p>}
  </form>
}

interface TreeControls extends Omit<TreeProps, 'sources'> {
  expanded: ReadonlySet<string>
  creation?: Creation
  toggle: (path: string) => void
  openCreation: (creation: Creation) => void
  cancelCreation: () => void
}

function SourceFolder({ tree, name, path, controls }: {
  tree: SourceTree; name: string; path: string; controls: TreeControls
}) {
  const contentsId = useId()
  const optionsId = useId()
  const addButton = useRef<HTMLButtonElement>(null)
  const { selected, disabled, dirtyPaths, expanded, onSelect, creation, openCreation, cancelCreation, toggle, onCreate } = controls
  const open = expanded.has(path)
  const adding = creation?.directory === path ? creation : undefined
  const kind = adding?.kind
  const choosing = !!adding && !kind
  const FolderIcon = open ? FolderOpen : Folder
  const sortedFiles = [...tree.files].sort((left, right) => left.path.localeCompare(right.path))

  function closeCreation() {
    cancelCreation()
    addButton.current?.focus()
  }

  function renderFile(file: SkillSourceFile) {
    const Icon = file.contents.type.startsWith('image/') ? FileImage : FileText
    const dirty = dirtyPaths.has(file.path)
    return <button key={file.path} type="button" className="skill-source-file" aria-current={file.path === selected ? 'true' : undefined}
      aria-description={dirty ? '未保存草稿' : undefined} title={file.path} disabled={disabled} onClick={() => onSelect(file.path)}>
      <Icon size={15} aria-hidden="true" /><span>{file.path.split('/').at(-1)}</span>
      {dirty && <span aria-hidden="true" className="skill-source-dirty" />}
    </button>
  }

  async function create(name: string, kind: EntryKind) {
    await onCreate?.(path, name, kind)
    if (kind === 'directory') requestAnimationFrame(() => addButton.current?.focus())
  }

  return <div className="skill-source-tree-folder">
    <div className="skill-source-tree-row">
      <button type="button" className={path ? 'skill-source-tree-toggle' : 'skill-source-tree-toggle skill-source-tree-root'}
        aria-expanded={open} aria-controls={contentsId} disabled={disabled} onClick={() => toggle(path)}>
        <ChevronDown size={13} aria-hidden="true" /><FolderIcon size={15} aria-hidden="true" /><span>{name}</span>
      </button>
      {onCreate && <button type="button" ref={addButton} className="skill-source-tree-add" aria-label={`在 ${path || name} 中新建`}
        title="新建" aria-expanded={choosing} aria-controls={choosing ? optionsId : undefined} disabled={disabled}
        onClick={() => { if (adding) closeCreation(); else openCreation({ directory: path }) }}><Plus size={16} aria-hidden="true" /></button>}
    </div>
    {open ? <div id={contentsId} className="skill-source-tree-branch">
      {choosing && <div id={optionsId} role="group" aria-label="新建类型" className="skill-source-create-options" onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeCreation() }
      }}>
        <button type="button" autoFocus disabled={disabled} onClick={() => openCreation({ directory: path, kind: 'file' })}>
          <FilePlus2 size={14} aria-hidden="true" />新建文件
        </button>
        <button type="button" disabled={disabled} onClick={() => openCreation({ directory: path, kind: 'directory' })}>
          <FolderPlus size={14} aria-hidden="true" />新建目录
        </button>
      </div>}
      {kind && <CreateSourceName key={kind} kind={kind} disabled={disabled} onCancel={closeCreation}
        onCreate={name => create(name, kind)} />}
      {sortedFiles.filter(file => file.path === skillEntryPath).map(renderFile)}
      {[...tree.directories.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([folderName, folder]) => {
        const folderPath = path ? `${path}/${folderName}` : folderName
        return <SourceFolder key={folderPath} name={folderName} path={folderPath} tree={folder} controls={controls} />
      })}
      {sortedFiles.filter(file => file.path !== skillEntryPath).map(renderFile)}
    </div> : <div id={contentsId} hidden />}
  </div>
}

export function SkillSourceTree({ sources, selected, disabled, dirtyPaths, onSelect, onCreate }: TreeProps) {
  const tree = useMemo(() => createTree(sources), [sources])
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(ancestors(selected)))
  const [creation, setCreation] = useState<Creation>()

  useLayoutEffect(() => {
    const paths = ancestors(selected)
    setExpanded(current => paths.every(path => current.has(path)) ? current : new Set([...current, ...paths]))
  }, [selected])

  function toggle(path: string) {
    setExpanded(current => current.has(path) ? new Set([...current].filter(open => open !== path)) : new Set([...current, path]))
    if (creation && (creation.directory === path || !path || creation.directory.startsWith(path + '/'))) setCreation(undefined)
  }

  function openCreation(next: Creation) {
    setExpanded(current => current.has(next.directory) ? current : new Set([...current, next.directory]))
    setCreation(next)
  }

  async function create(directory: string, name: string, kind: EntryKind) {
    if (!onCreate) return
    await onCreate(directory, name, kind)
    setCreation(current => current?.directory === directory && current.kind === kind ? undefined : current)
  }

  const controls: TreeControls = { selected, disabled, dirtyPaths, onSelect, creation, expanded, toggle, openCreation,
    onCreate: onCreate ? create : undefined, cancelCreation: () => setCreation(undefined) }

  return <nav className="skill-source-explorer" aria-label="源文件目录">
    <SourceFolder tree={tree} name={sources.root} path="" controls={controls} />
  </nav>
}
