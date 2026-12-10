import { useState, type FormEvent } from 'react'
import { Modal } from '../../app/Modal'
import { errorText } from '../../api/client'
import type { AccountSection } from './AccountMenu'
import { AuthPage } from './LoginPage'
import { legacySsoProviderCode, sessionApi, type AccountProfile, type ExternalIdentity, type SessionInfo, type SsoProvider } from './session-api'

export type AccountActions = {
  selectWorkspace: (workspaceId: string) => Promise<void>
  logout: () => Promise<void>
  onProfileSaved: (profile: AccountProfile) => void
  onUnbound: (id: string) => void
}

type IdentityAction = { kind: 'link'; provider: SsoProvider } | { kind: 'unlink'; identity: ExternalIdentity }

function AccountPanel({ session, selectWorkspace, logout, onUnbound, onProfileSaved, section }: {
  session: SessionInfo; section: 'profile' | 'settings' | 'workspace'
} & AccountActions) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editingProfile, setEditingProfile] = useState(false)
  const [identityAction, setIdentityAction] = useState<IdentityAction | null>(null)
  const [notice, setNotice] = useState('')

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

  function choose(action: IdentityAction | null) {
    setEditingProfile(false)
    setIdentityAction(action)
    setNotice('')
    setError('')
  }

  function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const profile = {
      displayName: String(fields.get('displayName') ?? '').trim(),
      avatarKey: String(fields.get('avatarKey') ?? '').trim() || null,
    }
    void run(async () => {
      await sessionApi.updateProfile(profile)
      onProfileSaved(profile)
      setEditingProfile(false)
      setNotice('个人资料已保存。')
    })
  }

  function confirmIdentityAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!identityAction) return
    const password = String(new FormData(event.currentTarget).get('password') ?? '')
    void run(async () => {
      if (identityAction.kind === 'unlink') {
        await sessionApi.unbindSso(identityAction.identity.id, password)
        setIdentityAction(null)
        setNotice('已解除绑定。')
        onUnbound(identityAction.identity.id)
        return
      }
      const location = new URL(await sessionApi.bindSso(password, identityAction.provider.providerCode), window.location.origin)
      if (location.protocol !== 'https:' && location.origin !== window.location.origin) throw new Error('Invalid SSO destination')
      window.location.assign(location.href)
    })
  }

  return <div className="auth-account">
    <p className="auth-account-name">{session.user?.displayName}</p>
    {section !== 'settings' && session.user?.username && <p>账号名：{session.user.username}</p>}
    {section !== 'settings' && (editingProfile ? <form className="auth-form" onSubmit={saveProfile}>
      <label>显示名称<input name="displayName" defaultValue={session.user?.displayName} maxLength={255} required /></label>
      <label>头像存储键<input name="avatarKey" defaultValue={session.user?.avatarKey ?? ''} maxLength={512}
        pattern="[a-zA-Z0-9_\-][a-zA-Z0-9._\-]*(/[a-zA-Z0-9_\-][a-zA-Z0-9._\-]*)*" title="填写相对存储键，例如 avatars/profile.png；留空可清除头像。" /></label>
      <button className="solid-button" type="submit" disabled={busy}>保存资料</button>
      <button className="auth-return" type="button" disabled={busy} onClick={() => { setEditingProfile(false); setError('') }}>取消</button>
    </form> : session.user?.username && <button className="auth-return" type="button" disabled={busy}
      onClick={() => { choose(null); setEditingProfile(true) }}>编辑个人资料</button>)}
    {section !== 'profile' && <>
      {session.workspaces.length ? <div className="auth-workspaces" aria-label="工作区">
        {session.workspaces.map(({ id, name }) => <button key={id} type="button" aria-current={id === session.workspaceId}
          disabled={busy || id === session.workspaceId} onClick={() => void run(() => selectWorkspace(id))}>{name}
          {id === session.workspaceId && <span>当前</span>}
        </button>)}
      </div> : <p className="auth-help">你的账号尚未加入工作区，请联系管理员。</p>}
      {session.externalIdentities.length > 0 && <section className="auth-identities" aria-label="已绑定账号">
        <h3>已绑定账号</h3>
        <ul>{session.externalIdentities.map(identity => <li key={identity.id}>
          <div><strong>{identity.displayName}</strong><span>{identity.subject}</span></div>
          {session.canUnlinkSso && <button type="button" disabled={busy}
            aria-label={`解绑 ${identity.displayName} ${identity.subject}`}
            onClick={() => choose({ kind: 'unlink', identity })}>解绑</button>}
        </li>)}</ul>
      </section>}
      {identityAction ? <form className="auth-form" method="post"
        key={identityAction.kind === 'link' ? 'link-' + identityAction.provider.providerCode : 'unlink-' + identityAction.identity.id}
        onSubmit={confirmIdentityAction}>
        <p>{identityAction.kind === 'link' ? '绑定' + identityAction.provider.displayName
          : `解除与 ${identityAction.identity.displayName}（${identityAction.identity.subject}）的绑定`}</p>
        <label>当前密码<input name="password" type="password" autoComplete="current-password" required /></label>
        <button className="solid-button" type="submit" disabled={busy}>{identityAction.kind === 'link' ? '继续绑定' : '确认解绑'}</button>
        <button className="auth-return" type="button" disabled={busy} onClick={() => choose(null)}>取消</button>
      </form> : session.canLinkSso && <div className="auth-providers">{session.ssoProviders.map(provider =>
        <button className="auth-return" type="button" key={provider.providerCode} disabled={busy}
          onClick={() => choose({ kind: 'link', provider })}>{provider.providerCode === legacySsoProviderCode ? '绑定企业账号' : '绑定' + provider.displayName}</button>
      )}</div>}
    </>}
    {notice && <p className="auth-status" role="status">{notice}</p>}
    {error && <p className="auth-error" role="alert">{error}</p>}
    {section === 'workspace' && <button className="auth-return" type="button" disabled={busy}
      onClick={() => void run(logout)}>退出登录</button>}
  </div>
}

export function AccountDialog({ section, close, ...props }: { session: SessionInfo; section: AccountSection; close: () => void } & AccountActions) {
  if (section === 'help') return <Modal title="账户帮助" close={close}>
    <div className="auth-account">
      <p>可在「设置」中切换工作区或管理绑定的企业账号。</p>
      <p>需要重置密码或开通工作区权限时，请联系管理员。</p>
    </div>
  </Modal>
  return <Modal title={section === 'profile' ? '个人资料' : '账户设置'} close={close}>
    <AccountPanel {...props} section={section} />
  </Modal>
}

export function WorkspaceSelection(props: { session: SessionInfo } & AccountActions) {
  return <AuthPage title="选择工作区"><AccountPanel {...props} section="workspace" /></AuthPage>
}
