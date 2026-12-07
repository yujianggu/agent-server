import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, FilePlus, FolderPlus, Upload } from 'lucide-react'

export function ModelLibraryCreate({ onUpload, onCreatePage, onCreateSpace }: {
  onUpload: () => void; onCreatePage: () => void; onCreateSpace: () => void
}) {
  const [open, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const actionsId = useId()

  useEffect(() => {
    if (!open) return
    function dismiss(event: PointerEvent) {
      if (!container.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  function close() {
    setOpen(false)
    trigger.current?.focus()
  }

  return <div className="model-library-create" ref={container} onBlur={(event) => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }} onKeyDown={(event) => {
    if (open && event.key === 'Escape') close()
  }}>
    <button className="solid-button" type="button" ref={trigger} aria-expanded={open}
      aria-controls={open ? actionsId : undefined} onClick={() => setOpen(!open)}>创建<ChevronDown size={16} /></button>
    {open && <div className="model-library-create-actions" id={actionsId}>
      <button type="button" onClick={() => { close(); onCreatePage() }}><FilePlus size={16} />添加页面</button>
      <button type="button" onClick={() => { close(); onUpload() }}><Upload size={16} />上传文件</button>
      <button type="button" onClick={() => { close(); onCreateSpace() }}><FolderPlus size={16} />创建资料空间</button>
    </div>}
  </div>
}
