import { useId, type KeyboardEvent, type ReactNode } from 'react'

export function SkillTabs<T extends string>({ label, options, value, onChange, children }: {
  label: string
  options: readonly { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
  children: ReactNode
}) {
  const panelId = useId()
  const tabId = (value: T) => panelId + '-' + value

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (index + options.length - 1) % options.length; break
      case 'ArrowRight': next = (index + 1) % options.length; break
      case 'Home': next = 0; break
      case 'End': next = options.length - 1; break
      default: return
    }
    event.preventDefault()
    const option = options[next]
    if (!option) return
    onChange(option.value)
    document.getElementById(tabId(option.value))?.focus()
  }

  return <>
    <div role="tablist" aria-label={label} className="skill-tabs">
      {options.map((option, index) => <button key={option.value} type="button" role="tab" id={tabId(option.value)}
        aria-controls={panelId} aria-selected={value === option.value} tabIndex={value === option.value ? 0 : -1}
        onKeyDown={event => moveTab(event, index)} onClick={() => onChange(option.value)}>{option.label}</button>)}
    </div>
    <div role="tabpanel" id={panelId} aria-labelledby={tabId(value)} tabIndex={0}>{children}</div>
  </>
}
