import { useCallback, useEffect, useState } from 'react'
import type { ConversationDetail } from '@agent-server/protocol'
import { ApiError, api, errorText } from '../../api/client'
import { openEventStream } from '../../api/stream'
import { applyConversationEvent, mergeMessages } from './conversationState'

export function useConversation(id?: string) {
  const [view, setView] = useState<ConversationDetail | null>(null)
  const [error, setError] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision((value) => value + 1), [])
  const current = id && view?.conversation.id === id ? view : null

  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    const { signal } = controller
    setLoadingEarlier(false)
    setError('')
    setConnecting(false)

    async function subscribe(conversationId: string) {
      let cursor: number | undefined
      let retryDelay = 300
      let refreshAfterFailure = false
      while (!signal.aborted) {
        try {
          if (cursor === undefined) {
            const snapshot = await api.detail(conversationId, signal)
            if (signal.aborted) return
            cursor = snapshot.cursor
            refreshAfterFailure = false
            setView((previous) => previous?.conversation.id === conversationId
              ? { ...snapshot, messages: mergeMessages(previous.messages, snapshot.messages),
                  nextCursor: (previous.messages[0]?.sequence ?? Infinity) < (snapshot.messages[0]?.sequence ?? Infinity)
                    ? previous.nextCursor : snapshot.nextCursor }
              : snapshot)
          }

          const events = await openEventStream(conversationId, cursor, signal)
          if (signal.aborted) return
          setConnecting(false)
          for await (const event of events) {
            if (signal.aborted) return
            if (event.conversationId !== conversationId || event.seq <= cursor) continue
            if (event.seq !== cursor + 1) {
              cursor = undefined
              refreshAfterFailure = true
              break
            }
            cursor = event.seq
            retryDelay = 300
            setView((previous) => previous?.conversation.id === conversationId
              ? applyConversationEvent(previous, event) : previous)
          }
        } catch (failure) {
          if (signal.aborted) return
          if (failure instanceof ApiError && failure.code === 'CURSOR_EXPIRED' && cursor !== undefined) {
            cursor = undefined
            refreshAfterFailure = true
            continue
          }
          if ((!refreshAfterFailure && cursor === undefined) || failure instanceof ApiError && [401, 403, 404].includes(failure.status)) {
            setView(null)
            setError(errorText(failure, '会话加载失败'))
            return
          }
        }

        setConnecting(true)
        await pause(retryDelay, signal)
        retryDelay = Math.min(retryDelay * 2, 5000)
      }
    }

    void subscribe(id)
    return () => controller.abort()
  }, [id, revision])

  async function loadEarlier() {
    if (!current?.nextCursor || loadingEarlier) return
    const id = current.conversation.id
    setLoadingEarlier(true)
    try {
      const page = await api.messages(id, current.nextCursor)
      setView((previous) => previous?.conversation.id === id
        ? { ...previous, messages: mergeMessages(page.items, previous.messages), nextCursor: page.nextCursor }
        : previous)
    } finally {
      setLoadingEarlier(false)
    }
  }

  return { current, error, connecting, loadingEarlier, refresh, loadEarlier }
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}
