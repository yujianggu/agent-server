import { useState, type FormEvent } from 'react'
import { Modal } from '../../app/Modal'
import { errorText } from '../../api/client'
import { AuthPage } from './LoginPage'
import { sessionApi, type SessionInfo } from './session-api'

export type AccountActions = {
  selectWorkspace: (workspaceId: string) => Promise<void>
  logout: () => Promise<void>
}

function AccountPanel({ session, selectWorkspace, logout }: { session: SessionInfo } & AccountActions) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [binding, setBinding] = useState(false)

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  function bind(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const password = String(new FormData(event.currentTarget).get('password') ?? '')
    void run(async () => {
      const location = new URL(await sessionApi.bindSso(password), window.location.origin)
      if (location.protocol !== 'https:' && location.origin !== window.location.origin) throw new Error('Invalid SSO destination')
      window.location.assign(location.href)
    })
  }

  return <div className="auth-account">
    <p className="auth-account-name">{session.user?.displayName}</p>
    {session.workspaces.length ? <div className="auth-workspaces" aria-label="工作区">
      {session.workspaces.map(({ id, name }) => <button key={id} type="button" aria-current={id === session.workspaceId}
        disabled={busy || id === session.workspaceId} onClick={() => void run(() => selectWorkspace(id))}>{name}
        {id === session.workspaceId && <span>当前</span>}
      </button>)}
    </div> : <p className="auth-help">你的账号尚未加入工作区，请联系管理员。</p>}
    {binding ? <form className="auth-form" method="post" onSubmit={bind}>
      <label>当前密码<input name="password" type="password" autoComplete="current-password" required /></label>
      <button className="solid-button" type="submit" disabled={busy}>继续绑定</button>
    </form> : session.canLinkSso && <button className="auth-return" type="button" disabled={busy} onClick={() => setBinding(true)}>绑定企业账号</button>}
    {error && <p className="auth-error" role="alert">{error}</p>}
    <button className="auth-return" type="button" disabled={busy} onClick={() => void run(logout)}>退出登录</button>
  </div>
}

export function AccountDialog(props: { session: SessionInfo; close: () => void } & AccountActions) {
  return <Modal title="账户" close={props.close}><AccountPanel {...props} /></Modal>
}

export function WorkspaceSelection(props: { session: SessionInfo } & AccountActions) {
  return <AuthPage title="选择工作区"><AccountPanel {...props} /></AuthPage>
}
