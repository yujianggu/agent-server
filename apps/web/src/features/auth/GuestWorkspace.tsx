import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, LogIn } from 'lucide-react'
import { PrimaryRail } from '../../app/navigation'
import { NewConversation } from '../chat/NewConversation'

export function GuestWorkspace({ children, navigate }: {
  children: (close: () => void) => ReactNode
  navigate: (path: string) => void
}) {
  const [visible, setVisible] = useState(true)
  const opener = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!visible) (trigger.current ?? opener.current)?.focus()
  }, [visible])
  const show = () => {
    trigger.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null
    setVisible(true)
  }

  function visit(path: string) {
    navigate(path)
    show()
  }

  return <>
    <div className="workspace">
      <PrimaryRail section="home" onHome={() => visit('/')} onProjects={() => visit('/projects')} onExperts={() => visit('/experts')}
        onBusinessSystems={() => visit('/business-systems')} onLibrary={() => visit('/library')}
        onTasks={() => visit('/tasks')} onPlugins={() => visit('/plugins')} />
      <main className="workspace-main" aria-label="工作区">
        <button className="guest-signin" type="button" ref={opener} onClick={show}><LogIn size={16} />登录</button>
        <NewConversation suggest={show} composer={<button className="guest-composer" type="button" onClick={show}>
          <span>登录后输入工作任务</span><ArrowUp size={20} />
        </button>} />
      </main>
    </div>
    {visible && children(() => setVisible(false))}
  </>
}
