import { useRef, useState } from 'react'
import { ApiError, currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { expertApi } from './api'
import { defaultExpertFolder } from './model'

export type ExpertDeleteTarget = {
  kind: 'expert' | 'category'
  id: string
  name: string
}

export function ExpertDeleteDialog({ target, close, removed }: {
  target: ExpertDeleteTarget
  close: () => void
  removed: (target: ExpertDeleteTarget) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const category = target.kind === 'category'

  async function remove() {
    if (inFlight.current) return
    const session = currentSessionRevision()
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      await (category ? expertApi.removeFolder(target.id) : expertApi.remove(target.id))
      if (session === currentSessionRevision()) removed(target)
    } catch (failure) {
      if (session !== currentSessionRevision()) return
      if (failure instanceof ApiError && failure.code === 'NOT_FOUND') removed(target)
      else setError(errorText(failure, '删除失败，请重试。'))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return <Modal title={category ? '删除分类' : '删除'} close={close} dismissible={!busy}>
    <p className="expert-delete-description">
      {category
        ? `删除「${target.name}」后，分类下的专家会移到「${defaultExpertFolder.name}」。`
        : `删除「${target.name}」后，工作区成员将无法再选择该专家。历史会话仍可查看。`}
    </p>
    {error && <p className="expert-error" role="alert">{error}</p>}
    <div className="modal-footer expert-actions">
      <button className="expert-button" type="button" disabled={busy} onClick={close}>取消</button>
      <button className="expert-button expert-delete-confirm" type="button" disabled={busy}
        onClick={() => void remove()}>{busy ? '正在删除…' : '确认删除'}</button>
    </div>
  </Modal>
}
