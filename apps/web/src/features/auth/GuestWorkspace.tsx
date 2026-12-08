import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, LogIn } from 'lucide-react'
import { PrimaryRail } from '../../app/navigation'
import { WorkspaceHome } from '../../app/WorkspaceHome'
import { NewConversation } from '../chat/NewConversation'
import { chatUrl, isChatRoute } from '../chat/routes'

export function GuestWorkspace({ children, navigate, route }: {
  children: (close: () => void) => ReactNode
  navigate: (path: string) => void
  route: string
}) {
  const inChat = isChatRoute(route)
  const [visible, setVisible] = useState(true)
  const opener = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!visible) (trigger.current?.isConnected ? trigger.current : opener.current)?.focus()
  }, [visible])
  const show = () => {
    const active = document.activeElement
    trigger.current = active instanceof HTMLElement && active.matches('button, a[href]') ? active : null
    setVisible(true)
  }

  function visit(path: string) {
    navigate(path)
    show()
  }

  return <>
    <div className="workspace">
      <PrimaryRail section={inChat ? 'chat' : 'home'} onHome={() => visit('/')} onChat={() => visit(chatUrl())}
        onProjects={() => visit('/projects')} onExperts={() => visit('/experts')}
        onBusinessSystems={() => visit('/business-systems')} onLibrary={() => visit('/library')}
        onTasks={() => visit('/tasks')} onPlugins={() => visit('/plugins')} navigate={visit} />
      <main className="workspace-main" aria-label="工作区">
        {inChat ? <>
          <button className="guest-signin" type="button" ref={opener} onClick={show}><LogIn size={16} />登录</button>
          <NewConversation suggest={show} composer={<button className="guest-composer" type="button" onClick={show}>
          <span>登录后输入工作任务</span><ArrowUp size={20} />
          </button>} />
        </> : <WorkspaceHome navigate={visit} accountAction={
          <button className="quality-guest-signin" type="button" ref={opener} onClick={show}><LogIn size={16} />登录</button>
        } />}
      </main>
    </div>
    {visible && children(() => setVisible(false))}
  </>
}
