import { PanelLeftClose } from 'lucide-react'
import { InternalLink, type Navigate } from '../../app/navigation'
import type { LaboratoryRoute } from './routes'

export function LaboratorySidebar({ current, navigate, collapse }: {
  current: LaboratoryRoute
  navigate: Navigate
  collapse: () => void
}) {
  const { section, page } = current
  return <aside className="sidebar" aria-label={section.title + ' 菜单'}>
    <header className="sidebar-header">
      <h2>{section.title}</h2>
      <button type="button" className="icon-button" aria-label="收起二级菜单" title="收起二级菜单" onClick={collapse}>
        <PanelLeftClose size={17} aria-hidden="true" />
      </button>
    </header>
    <div className="sidebar-scroll">
      {section.pages.map(({ path, title, icon: Icon }) => <InternalLink className="sidebar-item" key={path}
        href={path} navigate={navigate} aria-current={path === page.path ? 'page' : undefined}>
        <Icon size={17} aria-hidden="true" />{title}
      </InternalLink>)}
    </div>
  </aside>
}

export function LaboratoryWorkspace({ page }: { page: LaboratoryRoute['page'] }) {
  const { title, icon: Icon } = page
  return <>
    <header className="thread-header">
      <div className="thread-identity"><Icon size={20} aria-hidden="true" /><h1>{title}</h1></div>
    </header>
    <div className="workspace-message">
      <p>{title}数据尚未接入。</p>
    </div>
  </>
}
