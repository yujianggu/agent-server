import { useId, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

export function SidebarGroup({ title, icon: Icon, expanded, onToggle, children }: {
  title: string; icon: LucideIcon; expanded: boolean; onToggle: () => void; children: ReactNode
}) {
  const itemsId = useId()
  return <section className="sidebar-group" aria-label={title}>
    <button type="button" className="sidebar-item" aria-expanded={expanded} aria-controls={itemsId} onClick={onToggle}>
      <Icon size={17} aria-hidden="true" />{title}
    </button>
    <div id={itemsId} className="sidebar-group-items" hidden={!expanded}>{children}</div>
  </section>
}
