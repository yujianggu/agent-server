import { useId, useRef, useState } from 'react'
import { projectIdSchema, type MarketKind } from '@agent-server/protocol'
import { BookText, ChevronRight, FolderCog, FolderKanban, GitFork, LayoutList, PanelLeftClose, ShieldCheck } from 'lucide-react'
import { InternalLink, type Navigate } from '../../app/navigation'
import { SidebarGroup } from '../../app/SidebarGroup'
import { SidebarRestore } from '../../app/SidebarRestore'
import { MarketAdminWorkspace } from '../plugins/MarketAdmin'
import { AdminProjectsWorkspace, adminProjectsPath } from './AdminProjectsWorkspace'
import { AdminSkillInstallations } from './AdminSkillInstallations'
import { AdminSystemSkills } from './AdminSystemSkills'
import { adminRoot, installationsPath, packageLabel, systemPath } from './system-skills'
import { DictionaryWorkspace } from './DictionaryWorkspace'
import { WorkDirectoriesWorkspace } from './WorkDirectoriesWorkspace'
import './admin-workspace.css'

export const adminUrl = () => '/admin'

const adminOverview = { url: '/admin/overview', title: '后台管理', icon: ShieldCheck }
const skillsOverview = { url: '/admin/skills/overview', title: '技能管理', icon: LayoutList }
const pluginsOverview = { url: '/admin/plugins/overview', title: '插件管理', icon: LayoutList }
const settingsOverview = { url: '/admin/settings/overview', title: '系统配置', icon: FolderCog }
const projectsEntry = { url: adminProjectsPath, title: '项目管理', icon: FolderKanban }
const projectsPage = { id: 'projects', url: adminProjectsPath, title: '项目列表', icon: LayoutList } as const

function packagePages(kind: MarketKind) {
  const label = packageLabel[kind]
  return [
    { id: 'items', url: kind === 'skill' ? adminUrl() : adminRoot(kind), title: '市场' + label + '列表', icon: LayoutList },
    { id: 'system', url: systemPath(kind), title: '系统安装' + label, icon: LayoutList },
    { id: 'installations', url: installationsPath(kind), title: '用户安装' + label, icon: LayoutList },
  ] as const
}

const skillPages = packagePages('skill')
const pluginPages = packagePages('plugin')
const dictionaryPage = { id: 'dictionaries', url: '/admin/dictionaries', title: '数据字典', icon: BookText } as const
const workDirectoriesPage = { id: 'work-directories', url: '/admin/work-directories', title: '工作目录', icon: FolderCog } as const
const marketSourcesPage = { id: 'sources', url: '/admin/market/sources', title: '市场来源配置', icon: GitFork } as const
const settingsPages = [dictionaryPage, workDirectoriesPage, marketSourcesPage] as const
const adminGroups = [
  { ...projectsEntry, id: 'projects', pages: [projectsPage] },
  { ...skillsOverview, id: 'skills', pages: skillPages },
  { ...pluginsOverview, id: 'plugins', pages: pluginPages },
  { ...settingsOverview, id: 'settings', pages: settingsPages },
] as const
const adminPages = adminGroups.map(group => group.pages).flat()

function AdminPageHeading({ title, parents, navigate }: {
  title: string; parents: readonly { title: string; url: string }[]; navigate: Navigate
}) {
  return <header className="admin-workspace-heading">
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
  const [groupsOpen, setGroupsOpen] = useState({ projects: false, skills: false, plugins: false, settings: false })
  const collapseButton = useRef<HTMLButtonElement>(null)
  const expandButton = useRef<HTMLButtonElement>(null)
  const main = useRef<HTMLElement>(null)
  const path = (route.split(/[?#]/)[0] ?? '').replace(/\/+$/, '')
  const project = /^\/admin\/projects\/([^/]+)$/.exec(path)?.[1]
  const projectId = projectIdSchema.safeParse(project).data
  const kind = path === '/admin/plugins' || path.startsWith('/admin/plugins/') ? 'plugin' : 'skill'
  const installing = path === systemPath(kind) + '/install'
  const pagePath = installing ? systemPath(kind) : path === '/admin/skills/sources' ? marketSourcesPage.url : path === '/admin/skills' ? adminUrl() : path
  const page = projectId ? projectsPage : adminPages.find(entry => entry.url === pagePath)
  const overview = [adminOverview, skillsOverview, pluginsOverview, settingsOverview].find(entry => entry.url === path)
  const entries = overview === settingsOverview ? settingsPages
    : overview === skillsOverview ? skillPages
    : overview === pluginsOverview ? pluginPages
    : [projectsEntry, skillsOverview, pluginsOverview, ...settingsPages]
  const marketParent = page?.id === 'sources' ? settingsOverview : kind === 'plugin' ? pluginsOverview : skillsOverview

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

  return <>
    <aside id={sidebarId} className="sidebar" aria-label="后台管理菜单">
      <header className="sidebar-header">
        <h2>后台管理</h2>
        <div className="sidebar-actions">
          <button className="icon-button" type="button" ref={collapseButton} aria-label="收起二级菜单" title="收起二级菜单"
            aria-expanded="true" aria-controls={sidebarId} onClick={() => toggleSidebar(false)}>
            <PanelLeftClose size={18} aria-hidden="true" />
          </button>
        </div>
      </header>
      <nav className="sidebar-scroll" aria-label="后台管理导航">
        {adminGroups.map(group => <SidebarGroup key={group.id} title={group.title} icon={group.icon} expanded={groupsOpen[group.id]}
          onToggle={() => setGroupsOpen(previous => ({ ...previous, [group.id]: !previous[group.id] }))}>
          {group.pages.map(({ id, url, title, icon: Icon }) => <InternalLink key={id} className="sidebar-item" href={url}
            navigate={selectPage} aria-current={page?.url === url ? 'page' : undefined}>
            <Icon size={17} aria-hidden="true" />{title}
          </InternalLink>)}
        </SidebarGroup>)}
      </nav>
    </aside>
    {sidebarOpen && <button className="mobile-backdrop" type="button" aria-label="关闭二级菜单" onClick={() => toggleSidebar(false)} />}
    <main className="workspace-main admin-workspace" ref={main} tabIndex={-1}>
      {!sidebarOpen && <SidebarRestore buttonRef={expandButton} controls={sidebarId} open={() => toggleSidebar(true)} />}
      {page?.id === 'projects' ? <AdminProjectsWorkspace projectId={projectId} openDetail={openProjectDetail} closeDetail={closeProjectDetail} header={
        <AdminPageHeading title={projectsEntry.title} parents={[adminOverview]} navigate={followAdminLink} />
      } />
        : page?.id === 'dictionaries' ? <DictionaryWorkspace />
        : page?.id === 'work-directories' ? <WorkDirectoriesWorkspace header={
          <AdminPageHeading title={page.title} parents={[adminOverview, settingsOverview]} navigate={followAdminLink} />
        } />
        : page?.id === 'system' ? <AdminSystemSkills key={path} kind={kind} installing={installing} navigate={followAdminLink} header={
          <AdminPageHeading title={installing ? '安装系统' + packageLabel[kind] : page.title} navigate={followAdminLink}
            parents={installing ? [adminOverview, marketParent, page] : [adminOverview, marketParent]} />
        } />
        : page?.id === 'installations' ? <AdminSkillInstallations key={path} kind={kind} header={
          <AdminPageHeading title={page.title} parents={[adminOverview, marketParent]} navigate={followAdminLink} />
        } />
        : page ? <MarketAdminWorkspace key={page.url} section={page.id === 'sources' ? 'sources' : 'items'} kind={kind} header={
          <AdminPageHeading title={page.title} parents={[adminOverview, marketParent]} navigate={followAdminLink} />
        } />
        : overview ? <section className="admin-market-workspace admin-index">
          <AdminPageHeading title={overview.title} parents={overview === adminOverview ? [] : [adminOverview]} navigate={followAdminLink} />
          <nav className="admin-index-links" aria-label="管理入口">
            {entries.map(({ title, url, icon: Icon }) =>
              <InternalLink key={url} href={url} navigate={followAdminLink}>
                <Icon size={19} aria-hidden="true" />{title}<ChevronRight size={16} aria-hidden="true" />
              </InternalLink>)}
          </nav>
        </section>
        : <section className="admin-market-workspace">
          <header className="admin-workspace-heading"><h1>页面不存在</h1></header>
          <InternalLink className="text-button" href={adminUrl()} navigate={selectPage}>返回市场技能列表</InternalLink>
        </section>}
    </main>
  </>
}
