import { useEffect, useRef, useState, type ChangeEvent, type MouseEvent } from 'react'
import {
  marketGitCredentialSchema, marketSourceConnectionResultSchema, marketSourceConnectionSchema, type MarketSource,
} from '@agent-server/protocol'
import { errorText, request, write } from '../../api/client'

type Props = {
  gitProvider: string
  repoUrl: string
  sourceType: MarketSource['sourceType']
  kind: string
  defaultBranch?: string
  savedCode?: string
}
type Check = 'read' | 'write'

export function readCredential(form: FormData, reuse: boolean) {
  const username = String(form.get('gitUsername') ?? '')
  const token = String(form.get('gitToken') ?? '')
  return reuse && !username && !token ? undefined : { username, token }
}

export function MarketSourceAccess({ gitProvider, repoUrl, sourceType, kind, savedCode, defaultBranch }: Props) {
  const official = sourceType === 'official'
  const [mode, setMode] = useState<'empty' | 'valid' | 'invalid'>('empty')
  const [checking, setChecking] = useState<Check>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const required = !savedCode || mode !== 'empty'
  const target = { gitProvider, repoUrl, kind, sourceType, defaultBranch }
  const ready = !!gitProvider && !!kind && !!repoUrl && (!official || !required || mode === 'valid')

  function onCredentialChange(event: ChangeEvent<HTMLInputElement>) {
    pending.current?.abort()
    setError('')
    setNotice('')
    const value = readCredential(new FormData(event.currentTarget.form!), true)
    setMode(!value ? 'empty' : marketGitCredentialSchema.safeParse(value).success ? 'valid' : 'invalid')
  }

  async function test(event: MouseEvent<HTMLButtonElement>, check: Check) {
    if (pending.current) return
    const data = new FormData(event.currentTarget.form!)
    const credential = official ? readCredential(data, !!savedCode) : undefined
    const input = marketSourceConnectionSchema.safeParse({
      ...target, check, ...(credential ? { credential } : savedCode ? { sourceCode: savedCode } : {}),
    })
    if (!input.success) {
      setError('请检查 Git 平台和 HTTPS 仓库地址。')
      return
    }
    const controller = new AbortController()
    pending.current = controller
    setChecking(check)
    setError('')
    setNotice('')
    try {
      const result = await request('/admin/market/sources/test-connection', marketSourceConnectionResultSchema,
        { ...write(input.data), signal: controller.signal })
      if (controller.signal.aborted) return
      if (check === 'read') setNotice(official ? '仓库可读取。' : '仓库可匿名读取。')
      else if (result.writable) setNotice('推送服务可访问。分支保护规则以实际推送为准。')
      else setError('无法确认写入权限。')
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorText(failure, '无法连接仓库，请检查仓库地址和访问权限。'))
    } finally {
      pending.current = null
      setChecking(undefined)
    }
  }

  return <>
    {official && <>
      <div className="market-admin-wide market-admin-hint">
        {savedCode ? 'Access Token 已配置。两项均留空可保留原凭据，更换时请同时填写。' : '使用 Access Token 认证。请填写此仓库的 Git 用户名和令牌。'}
      </div>
      <label>Git 用户名<input name="gitUsername" required={required} autoComplete="off" spellCheck={false}
        maxLength={256} autoCapitalize="none" onChange={onCredentialChange} /></label>
      <label>Access Token<input name="gitToken" required={required} type="password" autoComplete="new-password"
        maxLength={4096} onChange={onCredentialChange} /></label>
    </>}
    <div className="market-admin-wide market-admin-section">
      <div className="market-admin-actions">
        <button type="button" className="market-admin-button" disabled={!ready || !!checking} onClick={e => test(e, 'read')}>
          {checking === 'read' ? '正在连接…' : '测试连接'}
        </button>
        {official && <button type="button" className="market-admin-button" disabled={!ready || !!checking} onClick={e => test(e, 'write')}>
          {checking === 'write' ? '正在验证…' : '验证写入权限'}
        </button>}
      </div>
      <span className="market-admin-hint">{official
        ? '写入前检查匿名读取和推送服务权限。请确认仓库为私有，分支保护规则以实际推送为准。'
        : '仅测试匿名读取权限。'}</span>
      {notice && <span className="market-admin-notice" role="status">{notice}</span>}
      {error && <span className="market-admin-error" role="alert">{error}</span>}
    </div>
  </>
}
