import { ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus, GraduationCap, PanelLeftClose, Pin, PinOff, Plus, Trash2 } from 'lucide-react'
import { useState, type RefObject } from 'react'
import type { Expert, ExpertFolder } from '@agent-server/protocol'
import { InternalLink, type Navigate } from '../../app/navigation'
import type { ExpertDeleteTarget } from './ExpertDeleteDialog'
import { expertUrl } from './model'

export function ExpertSidebar({
  items, folders, selection, pendingPins, changePin, navigate, collapse, create, createFolder, remove, menu,
}: {
  items?: Expert[]
  folders: ExpertFolder[]
  selection: { id?: string; folderId: string | null; pinned: boolean }
  pendingPins: ReadonlySet<string>
  changePin: (expert: Expert, pinned: boolean) => void
  navigate: Navigate
  collapse: () => void
  create: () => void
  createFolder: () => void
  remove: (target: ExpertDeleteTarget) => void
  menu: RefObject<HTMLElement | null>
}) {
  const [expansion, setExpansion] = useState<ReadonlyMap<string, boolean>>(new Map())
  const shortcuts = items?.filter(expert => expert.pinned)
  const changeFolder = (id: string, isOpen: boolean) => setExpansion(current => new Map(current).set(id, isOpen))
  const shortcutsUrl = expertUrl(undefined, null, true)
  const allUrl = expertUrl()

  function row(expert: Expert, shortcut = false) {
    const active = selection.id === expert.id && selection.pinned === shortcut
    const url = expertUrl(expert.id, expert.folderId, shortcut)
    const label = shortcut ? '取消置顶' : '置顶'
    const showPin = shortcut || !expert.pinned
    return <li key={expert.id} className={'sidebar-row expert-side-row' + (active ? ' selected' : '')}>
      <InternalLink href={url} className="sidebar-row-link" title={expert.name} navigate={navigate}
        aria-current={active ? 'page' : undefined}>
        <GraduationCap size={16} aria-hidden="true" /><span>{expert.name}</span>
      </InternalLink>
      {(showPin || expert.canManage) && <div className="row-actions">
        {showPin && <button type="button" className="icon-button" title={label} aria-label={`${label} ${expert.name}`}
          disabled={pendingPins.has(expert.id)} onClick={event => {
            if (event.detail === 0) {
              const focusTarget = shortcut
                ? menu.current?.querySelector<HTMLAnchorElement>(`a[href="${shortcutsUrl}"]`)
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
    <nav className="sidebar-scroll" aria-label="专家导航" ref={menu} tabIndex={-1}>
      <button className="sidebar-item new-link" type="button" onClick={create}><Plus size={17} />新建专家</button>
      <section className="expert-side-group" aria-label="置顶专家列表">
        <InternalLink className="sidebar-item" href={shortcutsUrl} navigate={navigate}
          aria-current={selection.pinned && !selection.id ? 'page' : undefined}><Pin size={17} />置顶专家</InternalLink>
        {shortcuts?.length === 0 && <p className="sidebar-empty expert-side-empty">暂无置顶专家</p>}
        {!!shortcuts?.length && <ul className="expert-side-list">{shortcuts.map(expert => row(expert, true))}</ul>}
      </section>
      <section className="expert-side-group" aria-label="全部专家列表">
        <div className="expert-side-heading">
          <InternalLink className="sidebar-item" href={allUrl} navigate={navigate}
            aria-current={!selection.id && !selection.folderId && !selection.pinned ? 'page' : undefined}>
            <Folder size={17} />全部专家
          </InternalLink>
          <button type="button" className="icon-button" aria-label="新建分类" title="新建分类" onClick={createFolder}>
            <FolderPlus size={17} />
          </button>
        </div>
        <ul className="expert-side-list">
          {folders.map(folder => {
            const active = selection.folderId === folder.id
            const expanded = expansion.get(folder.id) ?? active
            const controls = `expert-folder-${folder.id}`
            const Chevron = expanded ? ChevronDown : ChevronRight
            const Icon = expanded ? FolderOpen : Folder
            return <li key={folder.id}>
              <div className={'sidebar-row expert-side-folder' + (active && !selection.id ? ' selected' : '')}>
                <button type="button" className="icon-button sidebar-row-disclosure" aria-label={`${expanded ? '折叠' : '展开'} ${folder.name}`}
                  aria-expanded={expanded} aria-controls={controls} onClick={() => changeFolder(folder.id, !expanded)}>
                  <Chevron size={15} aria-hidden="true" />
                </button>
                <InternalLink className="sidebar-row-link" href={expertUrl(undefined, folder.id)} title={folder.name}
                  aria-current={active && !selection.id ? 'page' : undefined}
                  navigate={path => { changeFolder(folder.id, true); navigate(path) }}>
                  <Icon size={16} aria-hidden="true" /><span>{folder.name}</span>
                </InternalLink>
                {folder.canManage && <div className="row-actions">
                  <DeleteShortcut target={{ kind: 'category', id: folder.id, name: folder.name }} remove={remove} />
                </div>}
              </div>
              <ul id={controls} className="expert-side-list expert-side-children" hidden={!expanded}>
                {expanded && items?.filter(expert => expert.folderId === folder.id).map(expert => row(expert))}
              </ul>
            </li>
          })}
          {items?.filter(expert => expert.folderId === null).map(expert => row(expert))}
        </ul>
      </section>
    </nav>
  </aside>
}

function DeleteShortcut({ target, remove }: {
  target: ExpertDeleteTarget
  remove: (target: ExpertDeleteTarget) => void
}) {
  const label = target.kind === 'category' ? '删除分类' : '删除专家'
  return <button type="button" className="icon-button expert-delete-shortcut" title={label}
    aria-label={`${label} ${target.name}`} aria-haspopup="dialog" onClick={() => remove(target)}>
    <Trash2 size={15} aria-hidden="true" />
  </button>
}
