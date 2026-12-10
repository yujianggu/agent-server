import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { advanceSessionRevision, authenticationRequiredEvent, errorText, setSessionContext } from '../../api/client'
import { AccountMenu, type AccountSection } from './AccountMenu'
import { AccountDialog, WorkspaceSelection } from './AccountPanel'
import { AuthPage, LoginPage } from './LoginPage'
import { GuestWorkspace } from './GuestWorkspace'
import { isLoginPath, loginUrl, readLoginRoute, ssoErrorMessage, type LoginRoute } from './routes'
import { sessionApi, type AccountProfile, type SessionInfo } from './session-api'
import './auth.css'

type Check = { phase: 'checking' } | { phase: 'error'; message: string } | { phase: 'ready'; session: SessionInfo }
export type RenderAccountMenu = (openAdmin?: () => void) => ReactNode

function currentRoute() {
  const { pathname, search, hash } = window.location
  return readLoginRoute(pathname, search, hash)
}

function replacePath(path: string) {
  const { pathname, search, hash } = window.location
  if (pathname + search + hash !== path) window.history.replaceState(window.history.state, '', path)
}

export function AuthBoundary({ children }: {
  children: (renderAccountMenu: RenderAccountMenu, workspaceKey: string, canAccessAdmin: boolean) => ReactNode
}) {
  const [check, setCheck] = useState<Check>({ phase: 'checking' })
  const [route, setRoute] = useState(currentRoute)
  const [accountSection, setAccountSection] = useState<AccountSection | null>(null)
  const [recheckError, setRecheckError] = useState('')
  const routeRef = useRef(route)
  const sessionRef = useRef<SessionInfo | null>(null)
  const request = useRef<AbortController | null>(null)
  const accountTrigger = useRef<HTMLButtonElement>(null)

  const updateRoute = useCallback((next: LoginRoute) => {
    routeRef.current = next
    setRoute(next)
  }, [])

  const refresh = useCallback((keepWorkspace = false) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    const entry = routeRef.current
    if (isLoginPath(window.location.pathname)) replacePath(loginUrl(entry.returnTo))
    setRecheckError('')
    if (!keepWorkspace) setCheck({ phase: 'checking' })
    void sessionApi.get(signal).then((session) => {
      if (signal.aborted) return
      request.current = null
      sessionRef.current = session
      if (session.user && isLoginPath(window.location.pathname) && session.workspaceId && !entry.token) replacePath(entry.returnTo)
      setCheck({ phase: 'ready', session })
    }, (failure: unknown) => {
      if (signal.aborted) return
      request.current = null
      const message = errorText(failure, '暂时无法获取登录状态')
      if (keepWorkspace && sessionRef.current) {
        setRecheckError(message)
        return
      }
      sessionRef.current = null
      setCheck({ phase: 'error', message })
    })
  }, [])

  useLayoutEffect(() => {
    setSessionContext(check.phase === 'ready' ? check.session.context : null)
  }, [check])

  useEffect(() => {
    refresh()
    return () => request.current?.abort()
  }, [refresh])

  useEffect(() => {
    function authenticationRequired(event: Event) {
      if (request.current) return
      const { contextChanged } = (event as CustomEvent<{ contextChanged: boolean }>).detail
      advanceSessionRevision()
      setAccountSection(null)
      updateRoute(currentRoute())
      refresh(contextChanged)
    }
    function revisit() {
      if (sessionRef.current?.workspaceId && !isLoginPath(window.location.pathname)) return
      updateRoute(currentRoute())
      refresh()
    }
    window.addEventListener(authenticationRequiredEvent, authenticationRequired)
    window.addEventListener('popstate', revisit)
    return () => {
      window.removeEventListener(authenticationRequiredEvent, authenticationRequired)
      window.removeEventListener('popstate', revisit)
    }
  }, [refresh, updateRoute])

  function clearToken() {
    updateRoute({ ...routeRef.current, token: null, error: '' })
    if (sessionRef.current?.user) refresh()
  }

  function login() {
    advanceSessionRevision()
    updateRoute({ ...routeRef.current, error: '' })
    refresh()
  }

  async function logout() {
    await sessionApi.logout()
    advanceSessionRevision()
    setAccountSection(null)
    updateRoute({ returnTo: '/', token: null, error: '' })
    replacePath('/login')
    refresh()
  }

  async function selectWorkspace(workspaceId: string) {
    await sessionApi.selectWorkspace(workspaceId)
    advanceSessionRevision()
    setAccountSection(null)
    if (sessionRef.current?.workspaceId) {
      updateRoute({ returnTo: '/', token: null, error: '' })
      replacePath('/')
    }
    refresh()
  }

  if (check.phase === 'checking') return <AuthPage title="正在确认登录状态"><p role="status">请稍候…</p></AuthPage>
  if (check.phase === 'error') return <AuthPage title="无法确认登录状态">
    <p className="auth-error" role="alert">{check.message}</p>
    <button className="solid-button" type="button" onClick={() => refresh()}>重试</button>
  </AuthPage>

  const { session } = check
  const { user } = session
  if (!user || route.token) return <GuestWorkspace route={route.returnTo} navigate={path => {
    replacePath(path)
    updateRoute(currentRoute())
  }}>{close => <LoginPage route={route} providers={session.ssoProviders} onLogin={login} onClearToken={clearToken}
    close={() => { if (session.user && route.token) clearToken(); else close() }} />}</GuestWorkspace>
  function onUnbound(id: string) {
    const current = sessionRef.current
    if (!current || current.context !== session.context) return
    const updated = { ...current, externalIdentities: current.externalIdentities.filter(identity => identity.id !== id) }
    sessionRef.current = updated
    setCheck({ phase: 'ready', session: updated })
  }

  function onProfileSaved(profile: AccountProfile) {
    const current = sessionRef.current
    if (!current?.user || current.context !== session.context) return
    const updated = { ...current, user: { ...current.user, ...profile } }
    sessionRef.current = updated
    setCheck({ phase: 'ready', session: updated })
  }

  const actions = { session, logout, selectWorkspace, onUnbound, onProfileSaved }

  function closeAccountDialog() {
    setAccountSection(null)
    requestAnimationFrame(() => accountTrigger.current?.focus({ preventScroll: true }))
  }

  const renderAccountMenu: RenderAccountMenu = openAdmin => session.mode === 'managed' ? <AccountMenu user={user}
    workspaceName={session.workspaces.find(workspace => workspace.id === session.workspaceId)?.name}
    trigger={accountTrigger} openSection={setAccountSection} openAdmin={openAdmin} logout={logout} /> : undefined
  const workspaceKey = JSON.stringify([user.id, session.workspaceId])
  return <div className="auth-app" key={workspaceKey}>
    {session.workspaceId ? <>
      {children(renderAccountMenu, workspaceKey, session.canAccessAdmin)}
      {accountSection && <AccountDialog {...actions} section={accountSection} close={closeAccountDialog} />}
    </> : <WorkspaceSelection {...actions} />}
    {recheckError ? <div className="notice">
      <p role="alert">{recheckError}</p>
      <button className="text-button" type="button" onClick={() => refresh(true)}>重试</button>
    </div> : route.error && <div className="notice">
      <p role="alert">{ssoErrorMessage(route.error)}</p>
      <button className="text-button" type="button" onClick={() => updateRoute({ ...route, error: '' })}>关闭</button>
    </div>}
  </div>
}
