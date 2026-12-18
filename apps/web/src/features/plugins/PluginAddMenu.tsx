import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, Plus, type LucideIcon } from 'lucide-react'
import './plugin-add.css'

export function PluginAddMenu<T extends { label: string; icon: LucideIcon }>({ title, label = title, disabled, choices, onChoose }: {
  title: string; label?: string; disabled?: boolean
  choices: readonly T[]; onChoose: (choice: T, trigger: HTMLButtonElement) => void
}) {
  const [open, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menuId = useId()

  useEffect(() => {
    if (!open) return
    container.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus()
    function dismiss(event: PointerEvent) {
      if (!container.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      setOpen(false)
      trigger.current?.focus()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem]'))
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'ArrowUp' ? index - 1 : index + 1
    event.preventDefault()
    items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (next + items.length) % items.length]?.focus()
  }

  return <div className="plugin-add" ref={container} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }}>
    <button className="plugin-add-trigger" ref={trigger} disabled={disabled} aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? menuId : undefined} type="button" onClick={() => setOpen(value => !value)}
      onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true) } }}>
      <Plus size={17} aria-hidden="true" />{title}<ChevronDown size={14} aria-hidden="true" />
    </button>
    {open && <div className="plugin-add-menu" id={menuId} role="menu" aria-label={label} onKeyDown={move}>
      {choices.map(choice => <button type="button" key={choice.label} role="menuitem" disabled={disabled}
        onClick={() => {
          setOpen(false)
          if (trigger.current) onChoose(choice, trigger.current)
        }}>
        <choice.icon size={16} aria-hidden="true" />{choice.label}
      </button>)}
    </div>}
  </div>
}
