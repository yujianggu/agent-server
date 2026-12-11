import type { ReactNode, Ref } from 'react'
import { PanelLeftOpen } from 'lucide-react'

export function SidebarRestore({ buttonRef, controls, open, children }: {
  buttonRef: Ref<HTMLButtonElement>; controls?: string; open: () => void; children?: ReactNode
}) {
  return <div className="restore-tools">
    <button type="button" className="icon-button" ref={buttonRef} aria-label="展开二级菜单" title="展开二级菜单"
      aria-expanded="false" aria-controls={controls} onClick={open}><PanelLeftOpen size={19} aria-hidden="true" /></button>
    {children}
  </div>
}
