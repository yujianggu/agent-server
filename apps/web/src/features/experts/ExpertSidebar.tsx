import { Folder, FolderPlus, PanelLeftClose, Pin, PinOff, Plus, Store, Trash2 } from 'lucide-react'
import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import type { Expert, ExpertFolder } from '@agent-server/protocol'
import { directoryGlyph, expertGlyph } from '../../app/directory-icons'
import { InternalLink, type Navigate } from '../../app/navigation'
import type { ExpertDeleteTarget } from './ExpertDeleteDialog'
import { defaultExpertFolder, expertFolderName, expertMarketUrl, expertUrl } from './model'

export function ExpertSidebar({
  items, folders, selection, pendingPins, changePin, navigate, collapse, create, createInFolder, createFolder, remove, menu,
}: {
  items?: Expert[]
  folders: ExpertFolder[]
  selection: { id?: string; folderId: string | null; pinned: boolean; market: boolean }
  pendingPins: ReadonlySet<string>
  changePin: (expert: Expert, pinned: boolean) => void
  navigate: Navigate
  collapse: () => void
  create: () => void
  createInFolder: (folderId: string | null) => void
  createFolder: () => void
  remove: (target: ExpertDeleteTarget) => void
  menu: RefObject<HTMLElement | null>
}) {
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const [allOpen, setAllOpen] = useState(true)
  const [expansion, setExpansion] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [createTip, setCreateTip] = useState<{ label: string; top: number; right: number }>()
  const pinnedId = useId()
  const allId = useId()
  const createTipId = useId()
  const pinnedToggle = useRef<HTMLButtonElement>(null)
  const shortcuts = items?.filter(expert => expert.pinned)
  const changeFolder = (id: string, isOpen: boolean) => setExpansion(current => new Map(current).set(id, isOpen))
  const pinnedSelected = selection.pinned && !selection.id
  const allSelected = !selection.id && !selection.folderId && !selection.pinned && !selection.market
  const createActions = [
    { label: '新建业务分类', Icon: FolderPlus, action: createFolder },
    { label: '新建专家', accessibleLabel: `新建专家（${defaultExpertFolder.name}）`, Icon: Plus, action: () => createInFolder(null) },
  ]

  useEffect(() => {
    const dismiss = () => setCreateTip(undefined)
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss() }
    window.addEventListener('resize', dismiss)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  function showCreateTip(button: HTMLButtonElement, label: string) {
    const bounds = button.getBoundingClientRect()
    setCreateTip({ label, top: bounds.top - 6, right: window.innerWidth - bounds.right })
  }

  function row(expert: Expert, shortcut = false) {
    const active = !selection.market && selection.id === expert.id && selection.pinned === shortcut
    const url = expertUrl(expert.id, expert.folderId, shortcut)
    const Icon = expertGlyph(expert.icon)
    const label = shortcut ? '取消置顶' : '置顶'
    const showPin = shortcut || !expert.pinned
    return <li key={expert.id} className={'sidebar-row expert-side-row' + (active ? ' selected' : '')}>
      <InternalLink href={url} className="sidebar-row-link" title={expert.name} navigate={navigate}
        aria-current={active ? 'page' : undefined}>
        <Icon size={16} aria-hidden="true" /><span>{expert.name}</span>
      </InternalLink>
      {(showPin || expert.canManage) && <div className="row-actions">
        {showPin && <button type="button" className="icon-button" title={label} aria-label={`${label} ${expert.name}`}
          disabled={pendingPins.has(expert.id)} onClick={event => {
            if (event.detail === 0) {
              const focusTarget = shortcut
                ? pinnedToggle.current
                : event.currentTarget.closest('li')?.querySelector('a')
              focusTarget?.focus()
            }
            changePin(expert, !shortcut)
          }}>
          {shortcut ? <PinOff size={15} /> : <Pin size={15} />}
        </button>}
        {expert.canManage && <DeleteShortcut target={{ kind: 'expert', id: expert.id, name: expert.name }} remove={remove} />}
      </div>}
    </li>
  }

  return <aside className="sidebar" aria-label="专家菜单">
    <header className="sidebar-header">
      <h2>专家</h2>
      <button className="icon-button" type="button" onClick={collapse} aria-label="收起二级菜单"
        title="收起二级菜单" aria-expanded="true"><PanelLeftClose size={18} /></button>
    </header>
    <nav className="sidebar-scroll" aria-label="专家导航" ref={menu} tabIndex={-1} onScroll={() => setCreateTip(undefined)}>
      <button className="sidebar-item new-link" type="button" onClick={create}><Plus size={17} />新建专家</button>
      <section className="expert-side-group" aria-label="置顶专家列表">
        <div className={'sidebar-row' + (pinnedSelected ? ' selected' : '')}>
          <button type="button" className="sidebar-row-link" ref={pinnedToggle}
            aria-expanded={pinnedOpen} aria-controls={pinnedId} aria-current={pinnedSelected ? 'page' : undefined}
            onClick={() => setPinnedOpen(open => !open)}>
            <Pin size={17} aria-hidden="true" />置顶专家
          </button>
        </div>
        <div id={pinnedId} hidden={!pinnedOpen}>
          {shortcuts?.length === 0 && <p className="sidebar-empty expert-side-empty">暂无置顶专家</p>}
          {!!shortcuts?.length && <ul className="expert-side-list">{shortcuts.map(expert => row(expert, true))}</ul>}
        </div>
      </section>
      <section className="expert-side-group" aria-label="我的专家列表">
        <div className={'sidebar-row' + (allSelected ? ' selected' : '')}>
          <button type="button" className="sidebar-row-link"
            aria-expanded={allOpen} aria-controls={allId} aria-current={allSelected ? 'page' : undefined}
            onClick={() => {
              if (selection.market) {
                setAllOpen(true)
                navigate(expertUrl())
              } else setAllOpen(open => !open)
            }}>
            <Folder size={17} aria-hidden="true" />我的专家
          </button>
          {createActions.map(({ label, accessibleLabel, Icon, action }) => (
            <button key={label} type="button" className="icon-button sidebar-create-action"
              aria-label={accessibleLabel ?? label} aria-haspopup="dialog"
              aria-describedby={createTip?.label === label ? createTipId : undefined}
              onPointerEnter={event => { if (event.pointerType !== 'touch') showCreateTip(event.currentTarget, label) }}
              onPointerLeave={() => setCreateTip(undefined)}
              onFocus={event => { if (event.currentTarget.matches(':focus-visible')) showCreateTip(event.currentTarget, label) }}
              onBlur={() => setCreateTip(undefined)}
              onClick={() => { setCreateTip(undefined); action() }}>
              <Icon size={17} aria-hidden="true" />
            </button>
          ))}
        </div>
        <ul id={allId} className="expert-side-list" hidden={!allOpen}>
          {folders.map(folder => {
            const active = selection.folderId === folder.id
            const categorySelected = active && !selection.id
            const expanded = expansion.get(folder.id) ?? active
            const assignedFolderId = folder.id === defaultExpertFolder.id ? null : folder.id
            const folderExperts = expanded ? items?.filter(expert => expert.folderId === assignedFolderId) : undefined
            const controls = `expert-folder-${folder.id}`
            const Icon = directoryGlyph(folder.icon)
            const name = expertFolderName(folder)
            const toggleLabel = `${expanded ? '折叠' : '展开'} ${name}`
            const createLabel = `在${name}中新建专家`
            return <li key={folder.id}>
              <div className={'sidebar-row expert-side-folder' + (categorySelected ? ' selected' : '')}>
                <button type="button" className="icon-button sidebar-row-disclosure" aria-label={toggleLabel} title={toggleLabel}
                  aria-expanded={expanded} aria-controls={controls} onClick={() => changeFolder(folder.id, !expanded)}>
                  <Icon size={16} aria-hidden="true" />
                </button>
                <InternalLink className="sidebar-row-link" href={expertUrl(undefined, folder.id)} title={name}
                  aria-current={categorySelected ? 'page' : undefined}
                  navigate={path => {
                    if (categorySelected) {
                      changeFolder(folder.id, !expanded)
                      return
                    }
                    changeFolder(folder.id, true)
                    navigate(path)
                  }}>
                  <span>{name}</span>
                </InternalLink>
                {folder.canManage && <div className="row-actions">
                  <DeleteShortcut target={{ kind: 'category', id: folder.id, name }} remove={remove} />
                </div>}
                <button type="button" className="icon-button sidebar-create-action" aria-label={createLabel} title={createLabel}
                  aria-haspopup="dialog" onClick={() => { changeFolder(folder.id, true); createInFolder(assignedFolderId) }}>
                  <Plus size={15} aria-hidden="true" />
                </button>
              </div>
              <div id={controls} hidden={!expanded}>
                {folderExperts?.length === 0 && <p className="sidebar-empty expert-side-empty">还没有专家</p>}
                {!!folderExperts?.length && <ul className="expert-side-list expert-side-children">
                  {folderExperts.map(expert => row(expert))}
                </ul>}
              </div>
            </li>
          })}
        </ul>
      </section>
      <InternalLink className="sidebar-item expert-side-group" href={expertMarketUrl} navigate={navigate}
        aria-current={selection.market ? 'page' : undefined}>
        <Store size={17} aria-hidden="true" />专家市场
      </InternalLink>
    </nav>
    {createTip && <span id={createTipId} role="tooltip" className="expert-create-tooltip"
      style={{ top: createTip.top, right: createTip.right }}>{createTip.label}</span>}
  </aside>
}

function DeleteShortcut({ target, remove }: {
  target: ExpertDeleteTarget
  remove: (target: ExpertDeleteTarget) => void
}) {
  const label = target.kind === 'category' ? '删除分类' : '删除'
  return <button type="button" className="icon-button expert-delete-shortcut" title={label}
    aria-label={`${label} ${target.name}`} aria-haspopup="dialog" onClick={() => remove(target)}>
    <Trash2 size={15} aria-hidden="true" />
  </button>
}
