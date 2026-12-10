import { CircleHelp, CircleUserRound, LogOut, Settings, ShieldCheck } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { errorText } from '../../api/client'
import type { SessionUser } from './session-api'

const accountSections = [
  { section: 'profile', label: '个人资料', icon: CircleUserRound },
  { section: 'settings', label: '设置', icon: Settings },
  { section: 'help', label: '帮助', icon: CircleHelp },
] as const

export type AccountSection = typeof accountSections[number]['section']

function menuItems(menu: HTMLElement) {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
}

export function AccountMenu({ user, workspaceName, trigger, openSection, openAdmin, logout }: {
  user: SessionUser
  workspaceName?: string
  trigger: RefObject<HTMLButtonElement | null>
  openSection: (section: AccountSection) => void
  openAdmin?: () => void
  logout: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [error, setError] = useState('')
  const entry = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const focusLast = useRef(false)
  const menuId = useId()
  const initial = Array.from(user.displayName.trim() || user.username || '')[0]
  const avatar = <span className="account-avatar" aria-hidden="true">{initial || <CircleUserRound size={16} />}</span>

  useLayoutEffect(() => {
    const button = trigger.current
    const menu = panel.current
    if (!open || !button || !menu) return
    const rail = button.closest('nav')
    const position = () => {
      const bounds = button.getBoundingClientRect()
      const railBounds = rail?.getBoundingClientRect()
      if (railBounds && (bounds.bottom <= railBounds.top || bounds.top >= railBounds.bottom)) {
        setOpen(false)
        return
      }
      const maxBottom = window.innerHeight - menu.offsetHeight - 8
      menu.style.left = (bounds.right + 8) + 'px'
      menu.style.bottom = Math.max(8, Math.min(maxBottom, window.innerHeight - bounds.bottom)) + 'px'
    }
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    position()
    const items = menuItems(menu)
    items[focusLast.current ? items.length - 1 : 0]?.focus()
    rail?.addEventListener('scroll', position)
    window.addEventListener('resize', position)
    return () => {
      rail?.removeEventListener('scroll', position)
      window.removeEventListener('resize', position)
    }
  }, [open, trigger])

  useEffect(() => {
    if (!open) return
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !entry.current?.contains(event.target)) setOpen(false)
    }
    const dismiss = () => setOpen(false)
    document.addEventListener('pointerdown', dismissOutside)
    window.addEventListener('popstate', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      window.removeEventListener('popstate', dismiss)
    }
  }, [open])

  function closeAndFocusTrigger() {
    trigger.current?.focus({ preventScroll: true })
    setOpen(false)
  }

  function handleMenuKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault()
      closeAndFocusTrigger()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const items = menuItems(event.currentTarget)
    const current = items.findIndex(item => item === document.activeElement)
    const next = event.key === 'ArrowUp' ? current - 1 : current + 1
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (next + items.length) % items.length
    items[index]?.focus()
  }

  async function signOut() {
    if (loggingOut) return
    setLoggingOut(true)
    setError('')
    try {
      await logout()
    } catch (failure) {
      setError(errorText(failure, '退出登录失败'))
    } finally {
      setLoggingOut(false)
    }
  }

  return <div className="account-rail-entry" ref={entry} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }}>
    <button className="rail-button" ref={trigger} type="button" aria-label="账户" title="账户"
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      onClick={() => { focusLast.current = false; setOpen(value => !value) }}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        focusLast.current = event.key === 'ArrowUp'
        setOpen(true)
      }}>{avatar}</button>
    {open && <div className="account-menu" id={menuId} role="menu" aria-label="账户菜单" ref={panel}
      onKeyDown={handleMenuKeys}>
      <div className="account-menu-identity" role="presentation">
        {avatar}
        <div className="account-menu-name">
          <strong title={user.displayName}>{user.displayName || user.username}</strong>
          {workspaceName && <span title={workspaceName}>{workspaceName}</span>}
        </div>
      </div>
      <hr />
      {accountSections.map(({ section, label, icon: Icon }) => <button key={section} type="button"
        role="menuitem" tabIndex={-1} aria-haspopup="dialog"
        onClick={() => { closeAndFocusTrigger(); openSection(section) }}>
        <Icon size={17} aria-hidden="true" />{label}
      </button>)}
      {openAdmin && <button type="button" role="menuitem" tabIndex={-1}
        onClick={() => { closeAndFocusTrigger(); openAdmin() }}>
        <ShieldCheck size={17} aria-hidden="true" />后台管理
      </button>}
      <hr />
      <button type="button" role="menuitem" tabIndex={-1} aria-disabled={loggingOut || undefined}
        onClick={() => void signOut()}>
        <LogOut size={17} aria-hidden="true" />{loggingOut ? '正在退出…' : '退出登录'}
      </button>
      {error && <p className="auth-error" role="alert">{error}</p>}
    </div>}
  </div>
}
