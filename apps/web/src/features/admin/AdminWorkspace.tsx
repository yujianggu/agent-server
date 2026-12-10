import { useId, useRef, type ReactNode } from 'react'
import { projectIdSchema } from '@agent-server/protocol'
import { BookText, ChevronRight, FolderCog, FolderKanban, GitFork, LayoutList, PanelLeftClose, PanelLeftOpen, ShieldCheck } from 'lucide-react'
import { InternalLink, type Navigate } from '../../app/navigation'
import { MarketAdminWorkspace } from '../plugins/MarketAdmin'
import { AdminProjectsWorkspace, adminProjectsPath } from './AdminProjectsWorkspace'
import { DictionaryWorkspace } from './DictionaryWorkspace'
import { WorkDirectoriesWorkspace } from './WorkDirectoriesWorkspace'
import './admin-workspace.css'

export const adminUrl = () => '/admin'

const adminOverview = { url: '/admin/overview', title: '后台管理', icon: ShieldCheck }
const skillsOverview = { url: '/admin/skills/overview', title: '技能管理', icon: LayoutList }
const settingsOverview = { url: '/admin/settings/overview', title: '系统配置', icon: FolderCog }
const projectsPage = { id: 'projects', url: adminProjectsPath, title: '项目管理', icon: FolderKanban } as const
const skillPages = [
  { id: 'items', url: adminUrl(), title: '市场卡片', icon: LayoutList },
  { id: 'sources', url: '/admin/skills/sources', title: '来源配置', icon: GitFork },
] as const
const dictionaryPage = { id: 'dictionaries', url: '/admin/dictionaries', title: '数据字典', icon: BookText } as const
const workDirectoriesPage = { id: 'work-directories', url: '/admin/work-directories', title: '工作目录', icon: FolderCog } as const
const settingsPages = [dictionaryPage, workDirectoriesPage] as const
const adminGroups = [
  { id: 'skills', title: skillsOverview.title, pages: skillPages },
  { id: 'settings', title: settingsOverview.title, pages: settingsPages },
] as const
const adminPages = [projectsPage, ...adminGroups.map(group => group.pages).flat()]

function AdminPageHeading({ title, parents, menuControl, navigate }: {
  title: string; parents: readonly { title: string; url: string }[]; menuControl: ReactNode; navigate: Navigate
}) {
  return <header className="admin-workspace-heading">
    {menuControl}
    <nav className="admin-workspace-breadcrumb" aria-label="面包屑">
      <ol>
        {parents.map(parent => <li key={parent.url}>
          <InternalLink href={parent.url} navigate={navigate}>{parent.title}</InternalLink>
          <ChevronRight size={15} aria-hidden="true" />
        </li>)}
        <li><h1 tabIndex={-1} aria-current="page">{title}</h1></li>
      </ol>
    </nav>
  </header>
}

export function isAdminRoute(route: string) {
  return /^\/admin(?:[/?#]|$)/.test(route)
}

export function AdminWorkspace({ route, navigate, allowed, sidebarOpen, setSidebarOpen }: {
  route: string
  navigate: (path: string, keepSidebarOpen?: boolean, historyMode?: 'push' | 'replace') => void
  allowed: boolean
  sidebarOpen: boolean
  setSidebarOpen: (open: boolean) => void
}) {
  const sidebarId = useId()
  const collapseButton = useRef<HTMLButtonElement>(null)
  const expandButton = useRef<HTMLButtonElement>(null)
  const main = useRef<HTMLElement>(null)
  const path = (route.split(/[?#]/)[0] ?? '').replace(/\/+$/, '')
  const project = /^\/admin\/projects\/([^/]+)$/.exec(path)?.[1]
  const projectId = projectIdSchema.safeParse(project).data
  const page = projectId ? projectsPage : adminPages.find(entry => entry.url === path || (entry.id === 'items' && path === '/admin/skills'))
  const overview = [adminOverview, skillsOverview, settingsOverview].find(entry => entry.url === path)
  const entries = overview === settingsOverview ? settingsPages : overview === skillsOverview ? skillPages : [projectsPage, skillsOverview, ...settingsPages]

  function toggleSidebar(open: boolean) {
    setSidebarOpen(open)
    requestAnimationFrame(() => (open ? collapseButton : expandButton).current?.focus({ preventScroll: true }))
  }

  function selectPage(url: string) {
    navigate(url)
    if (window.matchMedia('(max-width: 760px)').matches) {
      requestAnimationFrame(() => main.current?.focus({ preventScroll: true }))
    }
  }

  function followAdminLink(url: string) {
    navigate(url)
    requestAnimationFrame(() => {
      const heading = main.current?.querySelector<HTMLElement>('.admin-workspace-breadcrumb h1')
      const focusTarget = heading ?? main.current
      focusTarget?.focus({ preventScroll: true })
    })
  }

  function openProjectDetail(url: string) {
    navigate(url, true)
    window.history.replaceState({ ...window.history.state, adminProjectDetail: true }, '')
  }

  function closeProjectDetail() {
    if (window.history.state?.adminProjectDetail === true) window.history.back()
    else navigate(adminProjectsPath, true, 'replace')
  }

  if (!allowed) return <main className="workspace-main">
    <div className="workspace-message">
      <h1>没有后台管理权限</h1>
      <p>请使用管理员账号访问。</p>
      <InternalLink className="text-button" href="/" navigate={navigate}>返回首页</InternalLink>
    </div>
  </main>

  const menuControl = !sidebarOpen && <button type="button" className="icon-button admin-menu-control" ref={expandButton}
    aria-expanded="false" aria-label="展开二级菜单" aria-controls={sidebarId} title="展开二级菜单" onClick={() => toggleSidebar(true)}>
    <PanelLeftOpen size={19} aria-hidden="true" />
  </button>

  return <>
    <aside id={sidebarId} className="sidebar admin-sidebar" hidden={!sidebarOpen} aria-label="后台管理菜单">
      <header className="sidebar-header">
        <ShieldCheck size={17} aria-hidden="true" />
        <h2>后台管理</h2>
        <button className="icon-button" type="button" ref={collapseButton} aria-label="收起二级菜单" title="收起二级菜单"
          aria-expanded="true" aria-controls={sidebarId} onClick={() => toggleSidebar(false)}>
          <PanelLeftClose size={18} aria-hidden="true" />
        </button>
      </header>
      <nav className="sidebar-scroll" aria-label="后台管理导航">
        <InternalLink className="sidebar-item admin-project-nav" href={projectsPage.url}
          navigate={selectPage} aria-current={page?.id === projectsPage.id ? 'page' : undefined}>
          <FolderKanban size={17} aria-hidden="true" />{projectsPage.title}
        </InternalLink>
        {adminGroups.map(group => <section className="admin-sidebar-group" key={group.id} aria-labelledby={`${sidebarId}-${group.id}`}>
          <h3 id={`${sidebarId}-${group.id}`}>{group.title}</h3>
          {group.pages.map(({ id, url, title, icon: Icon }) => <InternalLink key={id} className="sidebar-item" href={url}
            navigate={selectPage} aria-current={page?.id === id ? 'page' : undefined}>
            <Icon size={17} aria-hidden="true" />{title}
          </InternalLink>)}
        </section>)}
      </nav>
    </aside>
    {sidebarOpen && <button className="mobile-backdrop" type="button" aria-label="关闭二级菜单" onClick={() => toggleSidebar(false)} />}
    <main className="workspace-main admin-workspace" ref={main} tabIndex={-1}>
      {page?.id === 'projects' ? <AdminProjectsWorkspace projectId={projectId} openDetail={openProjectDetail} closeDetail={closeProjectDetail} header={
        <AdminPageHeading title={page.title} parents={[adminOverview]} menuControl={menuControl} navigate={followAdminLink} />
      } />
        : page?.id === 'dictionaries' ? <DictionaryWorkspace menuControl={menuControl} />
        : page?.id === 'work-directories' ? <WorkDirectoriesWorkspace header={
          <AdminPageHeading title={page.title} parents={[adminOverview, settingsOverview]} menuControl={menuControl} navigate={followAdminLink} />
        } />
        : page ? <MarketAdminWorkspace key={page.id} section={page.id} header={
          <AdminPageHeading title={page.title} parents={[adminOverview, skillsOverview]} menuControl={menuControl} navigate={followAdminLink} />
        } />
        : overview ? <section className="admin-market-workspace admin-index">
          <AdminPageHeading title={overview.title} parents={overview === adminOverview ? [] : [adminOverview]}
            menuControl={menuControl} navigate={followAdminLink} />
          <nav className="admin-index-links" aria-label="管理入口">
            {entries.map(({ title, url, icon: Icon }) =>
              <InternalLink key={url} href={url} navigate={followAdminLink}>
                <Icon size={19} aria-hidden="true" />{title}<ChevronRight size={16} aria-hidden="true" />
              </InternalLink>)}
          </nav>
        </section>
        : <section className="admin-market-workspace">
          <header className="admin-workspace-heading">{menuControl}<h1>页面不存在</h1></header>
          <InternalLink className="text-button" href={adminUrl()} navigate={selectPage}>返回市场卡片</InternalLink>
        </section>}
    </main>
  </>
}
