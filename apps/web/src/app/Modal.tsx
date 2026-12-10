import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react'
import { X } from 'lucide-react'

export function Modal({ title, close, children, className = '', dismissible = true, onEscape = close, initialFocus }: {
  title: string; close: () => void; children: ReactNode; className?: string; dismissible?: boolean; onEscape?: () => void
  initialFocus?: RefObject<HTMLElement | null>
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const headingId = useId()
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    initialFocus?.current?.focus()
    return () => dialog?.close()
  }, [initialFocus])

  return <dialog ref={ref} className={('modal ' + className).trim()} aria-labelledby={headingId}
    onCancel={(event) => { event.preventDefault(); if (dismissible) onEscape() }}
    onClick={(event) => { if (dismissible && event.target === event.currentTarget) close() }}>
    <section className="modal-body">
      <header className="modal-header">
        <h2 id={headingId}>{title}</h2>
        <button type="button" disabled={!dismissible} className="icon-button" aria-label="关闭弹窗" onClick={close}><X size={20} /></button>
      </header>
      {children}
    </section>
  </dialog>
}
