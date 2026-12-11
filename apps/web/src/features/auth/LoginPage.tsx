import { useState, type FormEvent, type ReactNode } from 'react'
import { Building2, KeyRound } from 'lucide-react'
import { minimumPasswordLength } from '@agent-server/protocol'
import { errorText } from '../../api/client'
import { sessionApi, type SsoProvider } from './session-api'
import { Modal } from '../../app/Modal'
import { ssoErrorMessage, type LoginRoute } from './routes'

export function AuthPage({ title, children }: { title: string; children: ReactNode }) {
  return <main className="auth-page">
    <section className="auth-card" aria-labelledby="auth-title">
      <KeyRound size={23} className="auth-mark" aria-hidden="true" />
      <h1 id="auth-title">{title}</h1>
      {children}
    </section>
  </main>
}

export function LoginPage({ route, providers, onLogin, onClearToken, close }: {
  route: LoginRoute
  providers: SsoProvider[]
  onLogin: () => void
  onClearToken: () => void
  close: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const token = route.token
  const invite = token?.mode === 'invite'
  const title = token ? invite ? '设置账号密码' : '重置密码' : '登录 Agent Server'
  const message = error || ssoErrorMessage(route.error)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const password = String(form.get('password') ?? '')
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (token) {
        await sessionApi.changePassword(token, password)
        setNotice(invite ? '密码已设置，现在可以登录。' : '密码已重置，现在可以登录。')
        onClearToken()
      } else {
        await sessionApi.login(String(form.get('identifier') ?? ''), password)
        onLogin()
      }
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  return <Modal title={title} close={close} className="workspace-login" dismissible={!busy}>
    {!token && <p className="login-intro">登录后即可继续你的任务。</p>}
    {!token && providers.length > 0 && <>
      <div className="auth-providers">{providers.map(({ providerCode, displayName }) =>
        <a key={providerCode} className="auth-sso" aria-disabled={busy || undefined}
          href={busy ? undefined : sessionApi.startSso(route.returnTo, providerCode)}><Building2 size={18} />{displayName} 登录</a>
      )}</div>
      <div className="login-divider">或使用账号密码</div>
    </>}
    <form key={token?.mode ?? 'login'} className="auth-form" method="post" onSubmit={(event) => void submit(event)}>
      {!token && <label>用户名或邮箱
        <input name="identifier" type="text" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required />
      </label>}
      <label>{token ? '新密码' : '密码'}
        <input name="password" type="password" autoComplete={token ? 'new-password' : 'current-password'}
          minLength={token ? minimumPasswordLength : undefined} aria-describedby={token ? 'password-length' : undefined} required />
      </label>
      {token && <p className="auth-help" id="password-length">请设置至少 {minimumPasswordLength} 个字符的密码。</p>}
      {message && <p className="auth-error" role="alert">{message}</p>}
      {notice && <p className="auth-status" role="status">{notice}</p>}
      <button className="solid-button" type="submit" disabled={busy}>{token ? invite ? '设置密码' : '重置密码' : '登录'}</button>
    </form>
    {token ? <button className="auth-return" type="button" disabled={busy} onClick={() => { setError(''); onClearToken() }}>返回登录</button> : <>
      <p className="auth-help">首次登录请使用邀请链接。忘记密码可联系管理员重置。</p>
    </>}
  </Modal>
}
