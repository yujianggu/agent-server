import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from 'react'
import { BookOpen, CalendarClock, ChartNoAxesCombined, FlaskConical, Folder, GraduationCap, House, Puzzle } from 'lucide-react'
import { BusinessSystemsRailButton, type BusinessSystemsPreview } from './BusinessSystemsRailButton'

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

const upper = [
  ['专家', GraduationCap], ['资料空间', BookOpen],
  ['定时任务', CalendarClock], ['插件', Puzzle], ['实验室', FlaskConical],
] as const

export function PrimaryRail({ section, onHome, onExperts, onProjects, onBusinessSystems, businessSystemsPreview,
  onPlugins, onLibrary, onTasks, accountButton }: {
  section: 'home' | 'experts' | 'projects' | 'business-systems' | 'plugins' | 'library' | 'tasks'
  onExperts: () => void
  onPlugins: () => void
  onLibrary: () => void
  onTasks: () => void
  onHome: () => void
  onProjects: () => void
  onBusinessSystems: () => void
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

  function railButton(label: string, Icon: typeof House, onClick?: () => void, active = false) {
    function show(button: HTMLButtonElement) {
      const bounds = button.getBoundingClientRect()
      setTip({ label, left: bounds.right + 12, top: Math.max(18, Math.min(window.innerHeight - 18, bounds.top + bounds.height / 2)) })
    }
    return <button key={label} type="button" className="rail-button" aria-label={label}
      aria-current={active ? 'page' : undefined} aria-disabled={onClick ? undefined : true}
      aria-describedby={tip?.label === label ? 'rail-menu-tip' : undefined}
      onPointerEnter={(event) => { if (event.pointerType !== 'touch') show(event.currentTarget) }}
      onPointerLeave={() => setTip(null)}
      onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) show(event.currentTarget) }}
      onBlur={() => setTip(null)} onClick={onClick}>
      <Icon size={active ? 21 : 20} />
    </button>
  }

  return <>
    <nav className="primary-rail" aria-label="一级菜单" onScroll={() => {
      setTip(null)
      businessSystemsPreview?.setOpen(false)
    }}>
      {railButton('首页', House, onHome, section === 'home')}
      {railButton(...upper[0], onExperts, section === 'experts')}
      {railButton('项目', Folder, onProjects, section === 'projects')}
      <BusinessSystemsRailButton active={section === 'business-systems'} navigate={onBusinessSystems} preview={businessSystemsPreview} />
      {railButton(...upper[1], onLibrary, section === 'library')}
      {railButton(...upper[2], onTasks, section === 'tasks')}
      {railButton(...upper[3], onPlugins, section === 'plugins')}
      {railButton(...upper[4])}
      <div className="rail-spacer" />
      {railButton('Token 用量', ChartNoAxesCombined)}
      {accountButton}
    </nav>
    {tip && <span className="rail-tooltip" role="tooltip" id="rail-menu-tip" style={{ left: tip.left, top: tip.top }}>
      {tip.label}{!['首页', '专家', '项目', '资料空间', '定时任务', '插件'].includes(tip.label) && ' · 暂未开放'}
    </span>}
  </>
}
