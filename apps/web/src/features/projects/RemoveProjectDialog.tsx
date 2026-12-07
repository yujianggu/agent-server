import { useState } from 'react'
import type { Project } from '@agent-server/protocol'
import { api, currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'

export function RemoveProjectDialog({ project, close, removed }: {
  project: Project; close: () => void; removed: (id: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function remove() {
    if (busy) return
    const session = currentSessionRevision()
    setBusy(true)
    setError('')
    try {
      await api.removeProject(project.id)
      if (session === currentSessionRevision()) removed(project.id)
    } catch (failure) {
      setError(errorText(failure, '移除失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  return <Modal title="移除项目" close={close} dismissible={!busy}>
    <p className="project-remove-description">「{project.name}」将从所有成员的项目列表中移除。历史聊天将转为只读，成员仍可在各自的个人聊天中查阅。资料原件和服务器文件会保留。</p>
    {error && <p className="project-mutation-error" role="alert">{error}</p>}
    <div className="modal-footer project-modal-actions">
      <button className="project-button" type="button" disabled={busy} onClick={close}>取消</button>
      <button className="project-button project-remove-confirm" type="button" disabled={busy}
        onClick={() => void remove()}>{busy ? '正在移除…' : '确认移除'}</button>
    </div>
  </Modal>
}
