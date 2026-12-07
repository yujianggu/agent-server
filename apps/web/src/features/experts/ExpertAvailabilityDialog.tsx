import { useRef, useState, type FormEvent } from 'react'
import type { Expert } from '@agent-server/protocol'
import { currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { expertApi } from './api'
import { useExpertRequest } from './queries'

export function ExpertDisableDialog({ expert, close, disabled }: {
  expert: Expert
  close: () => void
  disabled: (expert: Expert) => void
}) {
  const impact = useExpertRequest(true, expert.id, expertApi.disableImpact, '停用影响范围加载失败。')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current || !impact.data) return
    const revision = currentSessionRevision()
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const updated = await expertApi.availability(expert.id, false, reason.trim() || undefined)
      if (revision === currentSessionRevision()) disabled(updated)
    } catch (failure) {
      if (revision === currentSessionRevision()) setError(errorText(failure, '停用失败，请重试。'))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return <Modal title="停用专家" close={close} dismissible={!busy}>
    <form className="expert-availability-form" onSubmit={submit}>
      <p>停用「{expert.name}」后，新的调用和待派发的回合会停止。已派发的回合可以继续完成。</p>
      {impact.error && <div className="expert-empty"><p role="alert">{impact.error}</p>
        <button className="text-button" type="button" onClick={impact.reload}>重新加载</button>
      </div>}
      {!impact.data && !impact.error && <p className="expert-empty" role="status">正在统计影响范围…</p>}
      {impact.data && <dl className="expert-disable-impact">
        <div><dt>受影响成员</dt><dd>{impact.data.affectedUsers}</dd></div>
        <div><dt>引用会话</dt><dd>{impact.data.conversations}</dd></div>
        <div><dt>待派发回合</dt><dd>{impact.data.queued}</dd></div>
        <div><dt>已派发回合</dt><dd>{impact.data.dispatched}</dd></div>
      </dl>}
      <p className="expert-code">市场的安装入口将暂停。重新启用后可恢复原有上架状态和有效授权。</p>
      <label className="expert-field">停用原因（选填）
        <textarea rows={3} maxLength={500} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} />
      </label>
      {error && <p className="expert-error" role="alert">{error}</p>}
      <div className="modal-footer expert-actions">
        <button className="expert-button" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="expert-button expert-delete-confirm" type="submit" disabled={busy || !impact.data}>
          {busy ? '正在停用…' : '确认停用'}
        </button>
      </div>
    </form>
  </Modal>
}

export function ExpertUninstallDialog({ expert, close, removed }: {
  expert: Expert
  close: () => void
  removed: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current) return
    const revision = currentSessionRevision()
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      await expertApi.install(expert.id, false)
      if (revision === currentSessionRevision()) removed()
    } catch (failure) {
      if (revision === currentSessionRevision()) setError(errorText(failure, '移除安装失败，请重试。'))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return <Modal title="移除市场安装" close={close} dismissible={!busy}>
    <form className="expert-availability-form" onSubmit={submit}>
      <p>移除「{expert.name}」的市场安装后，历史会话仍可查看。通过定向分享获得的权限继续有效。</p>
      {error && <p className="expert-error" role="alert">{error}</p>}
      <div className="modal-footer expert-actions">
        <button className="expert-button" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="expert-button expert-delete-confirm" type="submit" disabled={busy}>{busy ? '正在移除…' : '确认移除'}</button>
      </div>
    </form>
  </Modal>
}
