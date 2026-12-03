import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { PanelsTopLeft } from 'lucide-react'

export interface BusinessSystemsPreview {
  open: boolean
  setOpen: (open: boolean) => void
  render: (searchRef: RefObject<HTMLInputElement | null>, close: () => void) => ReactNode
}

const panelId = 'business-systems-quick-list'

export function BusinessSystemsRailButton({ active, navigate, preview }: {
  active: boolean
  navigate: () => void
  preview?: BusinessSystemsPreview
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const closeTimer = useRef<number | undefined>(undefined)
  const focusSearch = useRef(false)
  const restoringFocus = useRef(false)
  const [position, setPosition] = useState<{ top: number; left: number }>()
  const setOpen = preview?.setOpen
  const visible = !!preview?.open && !!position

  const close = useCallback(() => {
    window.clearTimeout(closeTimer.current)
    focusSearch.current = false
    setOpen?.(false)
  }, [setOpen])

  useLayoutEffect(() => {
    if (visible && focusSearch.current) {
      focusSearch.current = false
      search.current?.focus()
    }
  }, [visible])

  useEffect(() => {
    if (!visible) return
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) close()
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (container.current?.contains(document.activeElement)) {
        event.preventDefault()
        restoringFocus.current = true
        trigger.current?.focus()
        restoringFocus.current = false
      }
      close()
    }
    window.addEventListener('resize', close)
    window.addEventListener('keydown', dismissOnEscape)
    document.addEventListener('pointerdown', dismissOutside)
    return () => {
      window.clearTimeout(closeTimer.current)
      window.removeEventListener('resize', close)
      window.removeEventListener('keydown', dismissOnEscape)
      document.removeEventListener('pointerdown', dismissOutside)
    }
  }, [close, visible])

  function open(withFocus = false) {
    if (!setOpen || !trigger.current) return
    window.clearTimeout(closeTimer.current)
    if (visible) {
      if (withFocus) search.current?.focus()
      return
    }
    const bounds = trigger.current.getBoundingClientRect()
    setPosition({ left: bounds.right + 14, top: Math.max(8, Math.min(bounds.top - 4, window.innerHeight - 402)) })
    focusSearch.current = withFocus
    setOpen(true)
  }

  return <div className="business-systems-rail-entry" ref={container}
    onPointerLeave={() => {
      if (visible && !panel.current?.contains(document.activeElement)) closeTimer.current = window.setTimeout(close, 220)
    }}
    onBlur={(event) => {
      if (visible && !event.currentTarget.contains(event.relatedTarget)) close()
    }}>
    <button type="button" className="rail-button" ref={trigger} aria-label="业务系统"
      title={preview ? undefined : '业务系统'} aria-current={active ? 'page' : undefined}
      aria-expanded={preview ? visible : undefined} aria-controls={visible ? panelId : undefined}
      aria-keyshortcuts={preview ? 'ArrowDown' : undefined}
      onPointerEnter={(event) => { if (event.pointerType !== 'touch') open() }}
      onFocus={(event) => {
        if (!restoringFocus.current && event.currentTarget.matches(':focus-visible')) open()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' || !preview) return
        event.preventDefault()
        open(true)
      }}
      onClick={() => { close(); navigate() }}>
      <PanelsTopLeft size={active ? 21 : 20} />
    </button>
    {visible && <div className="business-systems-rail-panel" id={panelId} role="region"
      aria-label="业务系统快捷列表" ref={panel} style={position}
      onPointerEnter={() => window.clearTimeout(closeTimer.current)}>
      {preview?.render(search, close)}
    </div>}
  </div>
}
