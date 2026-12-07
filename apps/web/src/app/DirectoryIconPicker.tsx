import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { ExpertIcon } from '@agent-server/protocol'
import { directoryIconOptions } from './directory-icons'
import './directory-icon-picker.css'

export function DirectoryIconPicker<IconName extends ExpertIcon>({ icons, value, onChange, disabled, label }: {
  icons: readonly IconName[]
  value: IconName
  onChange: (icon: IconName) => void
  disabled: boolean
  label: string
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const selected = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const Icon = directoryIconOptions[value].icon

  useEffect(() => {
    if (!open) return
    selected.current?.focus({ preventScroll: true })
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismissOutside)
    return () => document.removeEventListener('pointerdown', dismissOutside)
  }, [open])

  function close() {
    setOpen(false)
    trigger.current?.focus()
  }

  return <div className="directory-icon-picker" ref={root}
    onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}
    onKeyDown={(event) => {
      if (open && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }}>
    <button ref={trigger} className="directory-icon-trigger" type="button" aria-label={`更换${label}`}
      title={`更换${label}`} aria-expanded={open} aria-controls={open ? panelId : undefined}
      disabled={disabled} onClick={() => setOpen(!open)}>
      <Icon size={20} /><ChevronDown size={13} />
    </button>
    {open && <div id={panelId} className="directory-icon-options" role="group" aria-label={label}>
      {icons.map((key) => {
        const { icon: Option, label } = directoryIconOptions[key]
        return <button ref={key === value ? selected : undefined} key={key} type="button" className="icon-button"
          aria-label={label} title={label} aria-pressed={key === value} onClick={() => { onChange(key); close() }}>
          <Option size={20} />
        </button>
      })}
    </div>}
  </div>
}
