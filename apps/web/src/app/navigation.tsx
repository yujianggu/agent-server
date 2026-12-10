import { useEffect, useLayoutEffect, useRef, useState, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from 'react'
import { BookOpen, CalendarClock, ChartNoAxesCombined, FlaskConical, Folder, GraduationCap, House, LayoutDashboard, MessageCircle, Puzzle, ShieldCheck } from 'lucide-react'
import { laboratorySections } from '../features/laboratory/routes'
import { BusinessSystemsRailButton, type BusinessSystemsPreview } from './BusinessSystemsRailButton'
import './laboratory-menu.css'

export type Navigate = (path: string) => void

export function InternalLink({
  navigate, href, children, ...attributes
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; navigate: Navigate }) {
  function open(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    navigate(href)
  }
  return <a {...attributes} href={href} onClick={open}>{children}</a>
}

export function conversationUrl(id: string) {
  return '/c/' + encodeURIComponent(id)
}

export function PrimaryRail({ section, onHome, onChat, onExperts, onProjects, onBusinessSystems, onBusinessDashboards, businessSystemsPreview,
  navigate, onPlugins, onLibrary, onTasks, onAdmin, accountButton }: {
  section: 'home' | 'chat' | 'experts' | 'projects' | 'business-systems' | 'business-dashboards' | 'plugins' | 'library' | 'tasks' | 'laboratory' | 'admin'
  onExperts: () => void
  navigate: Navigate
  onPlugins: () => void
  onLibrary: () => void
  onTasks: () => void
  onHome: () => void
  onChat: () => void
  onProjects: () => void
  onBusinessSystems: () => void
  onBusinessDashboards: () => void
  onAdmin?: () => void
  businessSystemsPreview?: BusinessSystemsPreview
  accountButton?: ReactNode
}) {
  const [tip, setTip] = useState<{ label: string; left: number; top: number } | null>(null)

  useEffect(() => {
    const dismiss = () => setTip(null)
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss() }
    window.addEventListener('resize', dismiss)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  function showTip(label: string, button: HTMLButtonElement) {
    const bounds = button.getBoundingClientRect()
    setTip({ label, left: bounds.right + 12, top: Math.max(18, Math.min(window.innerHeight - 18, bounds.top + bounds.height / 2)) })
  }

  function railButton(label: string, Icon: typeof House, onClick?: () => void, active = false) {
    return <button key={label} type="button" className="rail-button" aria-label={label}
      aria-current={active ? 'page' : undefined} aria-disabled={onClick ? undefined : true}
      aria-describedby={tip?.label === label ? 'rail-menu-tip' : undefined}
      onPointerEnter={(event) => { if (event.pointerType !== 'touch') showTip(label, event.currentTarget) }}
      onPointerLeave={() => setTip(null)}
      onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) showTip(label, event.currentTarget) }}
      onBlur={() => setTip(null)} onClick={onClick}>
      <Icon size={active ? 21 : 20} />
    </button>
  }

  return <>
    <nav className="primary-rail" aria-label="一级菜单" onScroll={() => {
      setTip(null)
      businessSystemsPreview?.setOpen(false)
    }}>
      <div className="rail-group" role="group" aria-label="业务工作台">
        {railButton('首页', House, onHome, section === 'home')}
        <BusinessSystemsRailButton active={section === 'business-systems'} navigate={onBusinessSystems} preview={businessSystemsPreview} />
        {railButton('业务看板', LayoutDashboard, onBusinessDashboards, section === 'business-dashboards')}
      </div>
      <hr className="rail-divider" />
      <div className="rail-group" role="group" aria-label="工作执行">
        {railButton('聊天', MessageCircle, onChat, section === 'chat')}
        {railButton('项目', Folder, onProjects, section === 'projects')}
        {railButton('定时任务', CalendarClock, onTasks, section === 'tasks')}
      </div>
      <hr className="rail-divider" />
      <div className="rail-group" role="group" aria-label="业务支持">
        {railButton('资料空间', BookOpen, onLibrary, section === 'library')}
        {railButton('专家', GraduationCap, onExperts, section === 'experts')}
        {railButton('插件', Puzzle, onPlugins, section === 'plugins')}
        {onAdmin && railButton('后台管理', ShieldCheck, onAdmin, section === 'admin')}
        <LaboratoryRailMenu active={section === 'laboratory'} navigate={navigate} described={tip?.label === '实验室'}
          showTip={(button) => showTip('实验室', button)} hideTip={() => setTip(null)} />
      </div>
      <hr className="rail-divider rail-footer-divider" />
      <div className="rail-group" role="group" aria-label="账户与用量">
        {railButton('Token 用量', ChartNoAxesCombined)}
        {accountButton}
      </div>
    </nav>
    {tip && <span className="rail-tooltip" role="tooltip" id="rail-menu-tip" style={{ left: tip.left, top: tip.top }}>
      {tip.label}{tip.label === 'Token 用量' && ' · 暂未开放'}
    </span>}
  </>
}

function LaboratoryRailMenu({ active, navigate, described, showTip, hideTip }: {
  active: boolean
  navigate: Navigate
  described: boolean
  showTip: (button: HTMLButtonElement) => void
  hideTip: () => void
}) {
  const [open, setOpen] = useState(false)
  const entry = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const button = trigger.current
    const menu = panel.current
    if (!open || !button || !menu) return
    const rail = button.closest('nav')
    const positionMenu = () => {
      const bounds = button.getBoundingClientRect()
      const railBounds = rail?.getBoundingClientRect()
      if (railBounds && (bounds.bottom <= railBounds.top || bounds.top >= railBounds.bottom)) {
        setOpen(false)
        return
      }
      const maxTop = window.innerHeight - menu.offsetHeight - 8
      menu.style.left = (bounds.right + 8) + 'px'
      menu.style.top = Math.max(8, Math.min(bounds.top, maxTop)) + 'px'
    }
    positionMenu()
    menu.querySelector('a')?.focus({ preventScroll: true })
    rail?.addEventListener('scroll', positionMenu)
    return () => rail?.removeEventListener('scroll', positionMenu)
  }, [open])

  useEffect(() => {
    if (!open) return
    const dismiss = () => setOpen(false)
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !entry.current?.contains(event.target)) dismiss()
    }
    function dismissWithEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      trigger.current?.focus({ preventScroll: true })
      dismiss()
    }
    document.addEventListener('pointerdown', dismissOutside)
    window.addEventListener('keydown', dismissWithEscape)
    window.addEventListener('resize', dismiss)
    window.addEventListener('popstate', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      window.removeEventListener('keydown', dismissWithEscape)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('popstate', dismiss)
    }
  }, [open])

  function openWorkspace(path: string) {
    trigger.current?.focus({ preventScroll: true })
    setOpen(false)
    navigate(path)
  }

  return <div className="laboratory-rail-entry" ref={entry}
    onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}>
    <button type="button" className="rail-button" ref={trigger} aria-label="实验室"
      aria-current={active ? 'page' : undefined} aria-expanded={open} aria-controls={open ? 'laboratory-rail-menu' : undefined}
      aria-describedby={described ? 'rail-menu-tip' : undefined}
      onPointerEnter={(event) => { if (!open && event.pointerType !== 'touch') showTip(event.currentTarget) }}
      onPointerLeave={hideTip}
      onFocus={(event) => { if (!open && event.currentTarget.matches(':focus-visible')) showTip(event.currentTarget) }}
      onBlur={hideTip}
      onClick={() => { hideTip(); setOpen(!open) }}>
      <FlaskConical size={active ? 21 : 20} aria-hidden="true" />
    </button>
    {open && <div className="laboratory-menu-panel" id="laboratory-rail-menu" role="region" aria-label="实验室菜单" ref={panel}>
      {laboratorySections.map(({ title, pages, icon: Icon }) => <InternalLink className="laboratory-menu-item"
        key={title} href={pages[0].path} navigate={openWorkspace}>
        <Icon size={16} aria-hidden="true" />{title}
      </InternalLink>)}
    </div>}
  </div>
}
