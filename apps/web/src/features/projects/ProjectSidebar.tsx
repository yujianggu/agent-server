import { Folder, FolderPlus, PanelLeftClose, Pin, PinOff } from 'lucide-react'
import { useRef, type MouseEvent, type Ref } from 'react'
import type { ProjectSummary } from '@agent-server/protocol'
import { InternalLink, type Navigate } from '../../app/navigation'
import { pinnedProjectsUrl, projectGlyph, projectIndexUrl, projectRoute, projectUrl, type ProjectPinActions } from './model'
import { ProjectStatus } from './ProjectStatus'

export function ProjectSidebar({ route, items, error, loading, reload, navigate, browse, collapse, create, menuRef, pin }: {
  route: string
  items?: ProjectSummary[]
  error: string
  loading: boolean
  reload: () => void
  navigate: Navigate
  browse: Navigate
  collapse: () => void
  create: () => void
  menuRef: Ref<HTMLElement>
  pin: ProjectPinActions
}) {
  const { id, pinned } = projectRoute(route)
  const shortcuts = items?.filter((project) => project.pinned)
  const directory = useRef<HTMLElement>(null)

  function changePin(event: MouseEvent<HTMLButtonElement>, projectId: string, pinned: boolean) {
    if (event.detail === 0) {
      directory.current?.querySelector<HTMLAnchorElement>(`a[href="${projectUrl(projectId)}"]`)?.focus()
    }
    pin.change(projectId, pinned)
  }

  const actions = { pending: pin.pending, change: changePin, loading }
  return <aside className="sidebar" aria-label="项目菜单">
    <header className="sidebar-header">
      <h2>项目</h2>
      <div className="sidebar-actions">
        <button className="icon-button" type="button" onClick={collapse} aria-label="收起二级菜单"
          title="收起二级菜单" aria-expanded="true"><PanelLeftClose size={18} /></button>
      </div>
    </header>
    <nav ref={menuRef} tabIndex={-1} className="sidebar-scroll" aria-label="项目导航">
      <button className="sidebar-item new-link" type="button" onClick={create}><FolderPlus size={17} />新建项目</button>
      <section className="project-sidebar-group" aria-label="置顶项目列表">
        <InternalLink className="sidebar-item" href={pinnedProjectsUrl} navigate={browse}
          aria-current={pinned ? 'page' : undefined}><Pin size={17} />置顶项目</InternalLink>
        {!!shortcuts?.length && <ProjectLinks items={shortcuts} active={id} navigate={navigate} pin={actions} pinnedGroup />}
        {shortcuts?.length === 0 && <p className="sidebar-empty project-sidebar-empty">暂无置顶项目</p>}
      </section>
      <section ref={directory} className="project-sidebar-group" aria-label="全部项目列表">
        <InternalLink className="sidebar-item" href={projectIndexUrl} navigate={browse}
          aria-current={!id && !pinned ? 'page' : undefined}><Folder size={17} />全部项目</InternalLink>
        <ProjectStatus error={error} loading={!items} reload={reload} label="正在加载项目…" />
        {!!items?.length && <ProjectLinks items={items} active={id} navigate={navigate} pin={actions} />}
        {items?.length === 0 && <p className="sidebar-empty project-sidebar-empty">还没有项目</p>}
      </section>
    </nav>
  </aside>
}

function ProjectLinks({ items, active, navigate, pin, pinnedGroup = false }: {
  items: ProjectSummary[]
  active?: string
  navigate: Navigate
  pin: {
    pending: ReadonlySet<string>
    loading: boolean
    change: (event: MouseEvent<HTMLButtonElement>, id: string, pinned: boolean) => void
  }
  pinnedGroup?: boolean
}) {
  const label = pinnedGroup ? '取消置顶' : '置顶'
  return <ul className="project-sidebar-list">
    {items.map((project) => {
      const Icon = projectGlyph(project.icon)
      return <li key={project.id} className={'sidebar-row project-sidebar-row' + (active === project.id ? ' selected' : '')}>
        <InternalLink className="project-shortcut" title={project.name}
          href={projectUrl(project.id)} navigate={navigate} aria-current={active === project.id ? 'page' : undefined}>
          <Icon size={16} /><span>{project.name}</span>
        </InternalLink>
        {(pinnedGroup || !project.pinned) && <div className="row-actions">
          <button type="button" className="icon-button" title={label} aria-label={`${label} ${project.name}`}
            disabled={pin.loading || pin.pending.has(project.id)}
            onClick={(event) => pin.change(event, project.id, !pinnedGroup)}>
            {pinnedGroup ? <PinOff size={15} /> : <Pin size={15} />}
          </button>
        </div>}
      </li>
    })}
  </ul>
}
