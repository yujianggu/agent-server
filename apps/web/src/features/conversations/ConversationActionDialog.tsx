import { useRef, useState } from 'react'
import { conversationTitleLimit, renameConversationSchema, type Conversation } from '@agent-server/protocol'
import { api, ApiError, currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'

export type ConversationAction = 'rename' | 'delete'

export function ConversationActionDialog({ action, conversation, close, saved }: {
  action: ConversationAction
  conversation: Conversation
  close: () => void
  saved: (updated: Conversation | null) => void
}) {
  const [title, setTitle] = useState(conversation.title)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const titleInput = useRef<HTMLInputElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const renaming = action === 'rename'
  const name = renameConversationSchema.safeParse({ title })

  async function save() {
    if (busy || (renaming && !name.success)) return
    const session = currentSessionRevision()
    setBusy(true)
    setError('')
    try {
      const updated = name.success && renaming ? await api.renameConversation(conversation.id, name.data.title) : null
      if (!renaming) await api.deleteConversation(conversation.id)
      if (session === currentSessionRevision()) saved(updated)
    } catch (failure) {
      if (session !== currentSessionRevision()) return
      setError(failure instanceof ApiError && failure.code === 'TURN_ACTIVE'
        ? '请先停止生成，或等待当前回复结束后再删除。'
        : errorText(failure, renaming ? '重命名失败，请重试。' : '删除失败，请重试。'))
    } finally {
      setBusy(false)
    }
  }

  return <Modal title={renaming ? '重命名聊天' : '永久删除聊天'} close={close} dismissible={!busy}
    initialFocus={renaming ? titleInput : cancelButton}>
    <form onSubmit={(event) => { event.preventDefault(); void save() }}>
      {renaming ? <label className="chat-rename-field">
        聊天标题
        <input value={title} onChange={(event) => { setTitle(event.target.value); setError('') }}
          maxLength={conversationTitleLimit * 2} disabled={busy} ref={titleInput} />
      </label> : <p className="chat-delete-description">将永久删除「{conversation.title}」及其聊天记录。删除后无法恢复。</p>}
      {renaming && title.trim() && !name.success && <p className="chat-action-error" role="alert">{name.error.issues[0]?.message}</p>}
      {error && <p className="chat-action-error" role="alert">{error}</p>}
      <div className="modal-footer chat-action-footer">
        <button className="icon-button chat-action-cancel" type="button" disabled={busy} onClick={close} ref={cancelButton}>取消</button>
        <button className={'solid-button' + (renaming ? '' : ' chat-delete-confirm')} type="submit"
          disabled={busy || (renaming && !name.success)}>
          {renaming ? (busy ? '正在保存…' : '保存') : (busy ? '正在删除…' : '确认永久删除')}
        </button>
      </div>
    </form>
  </Modal>
}
