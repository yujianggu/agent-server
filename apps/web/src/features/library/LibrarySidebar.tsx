import { useCallback, useId, useRef, useState, type FormEvent } from 'react'
import { BookOpen, ChevronDown, Clock3, Cloud, Database, Folder, LayoutList, Layers3, PanelLeftClose, Plus, UserRound } from 'lucide-react'
import type { LibrarySource } from '@agent-server/protocol'
import { errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { InternalLink, type Navigate } from '../../app/navigation'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'
import { libraryApi } from './api'
import { libraryDirectoryUrl, libraryRoute, librarySourceUrl, librarySpaceUrl, libraryViews } from './model'
import type { LibraryDirectory } from './queries'

export const sourceIcons = { model: Layers3, feishu: Cloud, bos: Database } as const
const viewIcons = { all: LayoutList, mine: UserRound } as const

export function LibrarySidebar({ route, directory, navigate, collapse }: {
  route: string
  directory: LibraryDirectory
  navigate: Navigate
  collapse: () => void
}) {
  const location = libraryRoute(route)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [creating, setCreating] = useState<LibrarySource>()
  const aggregate = !location.sourceId && !location.spaceId && !location.itemId
  function toggle(id: string) {
    setCollapsed((previous) => previous.has(id) ? new Set([...previous].filter((value) => value !== id)) : new Set([...previous, id]))
  }

  return <aside className="sidebar library-sidebar" aria-label="资料空间菜单">
    <header className="sidebar-header"><h2><BookOpen size={17} />资料空间</h2>
      <button className="icon-button" type="button" onClick={collapse} aria-label="收起二级菜单"><PanelLeftClose size={18} /></button>
    </header>
    <nav className="sidebar-scroll" aria-label="资料空间导航">
      {libraryViews.slice(0, 2).map(([view, label]) => {
        const Icon = view === 'mine' ? viewIcons.mine : viewIcons.all
        return <InternalLink className="sidebar-item" href={libraryDirectoryUrl(view)} key={view} navigate={navigate}
          aria-current={aggregate && view === location.view ? 'page' : undefined}><Icon size={17} />{label}</InternalLink>
      })}
      <div className="sidebar-section library-source-directory">
        <h3>存储空间</h3>
        <ProjectStatus error={directory.error} loading={directory.loading && !directory.data} reload={directory.reload} label="正在加载存储空间…" />
        {directory.data?.map((source) => {
          const Icon = sourceIcons[source.kind]
          const expanded = !collapsed.has(source.id)
          return <section key={source.id}>
            <div className="library-source-row">
              <button type="button" className="icon-button library-source-toggle" aria-label={`${expanded ? '收起' : '展开'}${source.name}`}
                aria-expanded={expanded} onClick={() => toggle(source.id)}><ChevronDown size={14} /></button>
              <InternalLink className="sidebar-item library-source-link" href={librarySourceUrl(source.id)} navigate={navigate}
                aria-current={source.id === location.sourceId ? 'page' : undefined}><Icon size={17} /><span>{source.name}</span></InternalLink>
              <button type="button" className="icon-button library-source-new" aria-label={`在${source.name}创建资料空间`}
                onClick={() => setCreating(source)}><Plus size={17} /></button>
            </div>
            {expanded && !!source.spaces.length && <div className="library-spaces" role="group" aria-label={`${source.name}下的资料空间`}>
              {source.spaces.map((space) => <InternalLink key={space.id} className="sidebar-item" href={librarySpaceUrl(space.id)} navigate={navigate}
                aria-current={space.id === location.spaceId ? 'page' : undefined}><Folder size={15} /><span>{space.name}</span></InternalLink>)}
            </div>}
          </section>
        })}
      </div>
    </nav>
    <div className="library-recent-link"><InternalLink className="sidebar-item" href={libraryDirectoryUrl('recent')} navigate={navigate}
      aria-current={aggregate && location.view === 'recent' ? 'page' : undefined}><Clock3 size={17} />最近使用</InternalLink></div>
    {creating && <CreateLibrarySpace source={creating} close={() => setCreating(undefined)} onCreate={(id) => {
      setCreating(undefined)
      setCollapsed((previous) => new Set([...previous].filter((value) => value !== creating.id)))
      directory.reload()
      navigate(librarySpaceUrl(id))
    }} />}
  </aside>
}

export function CreateLibrarySpace({ source, close, onCreate }: { source: LibrarySource; close: () => void; onCreate: (id: string) => void }) {
  const memberLoad = useCallback((signal: AbortSignal) => libraryApi.members(source.id, signal), [source.id])
  const [invite, setInvite] = useState(false)
  const members = useProjectRequest(memberLoad, '加载工作区成员失败', 0, invite)
  const [name, setName] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const attempt = useRef<{ request: string; key: string } | null>(null)
  const inviteId = useId()
  const normalized = name.trim()

  function toggle(id: string) {
    setSelected((previous) => previous.has(id) ? new Set([...previous].filter((value) => value !== id)) : new Set([...previous, id]))
  }

  async function create(event: FormEvent) {
    event.preventDefault()
    if (!normalized || busy) return
    const input = { sourceId: source.id, name: normalized, memberIds: [...selected].sort() }
    const request = JSON.stringify(input)
    if (attempt.current?.request !== request) attempt.current = { request, key: crypto.randomUUID() }
    setBusy(true)
    setError('')
    try { onCreate((await libraryApi.create(input, attempt.current.key)).id) }
    catch (failure) { setError(errorText(failure, '创建资料空间失败')) }
    finally { setBusy(false) }
  }

  return <Modal title="创建资料空间" close={() => { if (!busy) close() }}>
    <form className="library-form" onSubmit={(event) => void create(event)}>
      <p className="library-context">{source.name}</p>
      <label className="search-field library-space-name"><Folder size={17} /><input autoFocus required maxLength={80} aria-label="资料空间名称"
        placeholder="为资料空间命名" value={name} onChange={(event) => setName(event.target.value)} /></label>
      <button type="button" className="section-toggle library-invite" aria-expanded={invite} aria-controls={inviteId}
        onClick={() => setInvite(!invite)}><ChevronDown size={16} />邀请用户{selected.size > 0 && <small>已选 {selected.size} 人</small>}</button>
      {invite && <div id={inviteId} className="library-invite-list">
        <ProjectStatus error={members.error} loading={members.loading && !members.data} reload={members.reload} label="正在加载成员…" />
        {members.data?.map((member) => <label key={member.id}><input type="checkbox" checked={selected.has(member.id)}
          disabled={selected.size >= 50 && !selected.has(member.id)} onChange={() => toggle(member.id)} />{member.displayName}</label>)}
        {members.data?.length === 0 && <p className="dialog-status">当前工作区暂无可邀请的成员。</p>}
      </div>}
      {error && <p className="library-error" role="alert">{error}</p>}
      <div className="modal-footer library-actions"><button type="button" className="library-button" disabled={busy} onClick={close}>取消</button>
        <button type="submit" className="solid-button" disabled={!normalized || busy}>{busy ? '正在创建…' : '创建'}</button></div>
    </form>
  </Modal>
}
