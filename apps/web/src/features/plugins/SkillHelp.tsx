import { useEffect, useId, useState, type ReactNode } from 'react'
import { CircleHelp } from 'lucide-react'

export function SkillHelp({ id, label, children }: { id?: string; label: string; children: ReactNode }) {
  const generatedId = useId()
  const tooltipId = id ?? generatedId
  const [open, setOpen] = useState<'preview' | 'pinned'>()
  useEffect(() => {
    if (!open) return
    function dismiss(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(undefined)
    }
    document.addEventListener('keydown', dismiss)
    return () => document.removeEventListener('keydown', dismiss)
  }, [open])

  return <span className="skill-id-help"
    onPointerEnter={() => setOpen(current => current ?? 'preview')}
    onPointerLeave={event => {
      if (open !== 'pinned' && !event.currentTarget.contains(document.activeElement)) setOpen(undefined)
    }}>
    <button type="button" aria-label={label} aria-describedby={tooltipId} aria-expanded={!!open}
      onFocus={() => setOpen('preview')} onBlur={() => setOpen(undefined)}
      onClick={event => {
        event.currentTarget.focus()
        setOpen(current => current === 'pinned' ? undefined : 'pinned')
      }}>
      <CircleHelp size={15} aria-hidden="true" />
    </button>
    <span className="skill-id-tooltip" id={tooltipId} role="tooltip" hidden={!open}>
      {children}
    </span>
  </span>
}
