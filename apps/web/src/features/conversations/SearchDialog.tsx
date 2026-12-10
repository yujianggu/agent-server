import { useEffect, useRef, useState } from 'react'
import { MessageSquare, Search } from 'lucide-react'
import type { Conversation } from '@agent-server/protocol'
import { api, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { conversationUrl, InternalLink, type Navigate } from '../../app/navigation'
import { projectLabel } from '../projects/model'

export function SearchDialog({ close, navigate, recent, revision }: {
  close: () => void
  navigate: Navigate
  recent: Conversation[]
  revision: number
}) {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<Conversation[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [resolvedQuery, setResolvedQuery] = useState('')
  const [retry, setRetry] = useState(0)
  const term = query.trim()
  const currentSearch = useRef<AbortController | undefined>(undefined)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus() }, [])

  useEffect(() => {
    if (!term) return
    const controller = new AbortController()
    const { signal } = controller
    currentSearch.current = controller
    const timer = setTimeout(() => {
      setLoading(true)
      setError('')
      api.search(term, undefined, signal).then((result) => {
        if (signal.aborted) return
        setItems(result.items)
        setCursor(result.nextCursor)
        setResolvedQuery(term)
      }, (failure: unknown) => {
        if (!signal.aborted) setError(errorText(failure, '搜索失败，请重试'))
      }).finally(() => {
        if (!signal.aborted) setLoading(false)
      })
    }, 200)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [term, retry, revision])

  async function loadMore() {
    if (!cursor || resolvedQuery !== term) return
    const signal = currentSearch.current?.signal
    setLoading(true)
    try {
      const page = await api.search(term, cursor, signal)
      if (signal?.aborted) return
      setItems((current) => [...new Map([...current, ...page.items].map((item) => [item.id, item])).values()])
      setCursor(page.nextCursor)
    } catch (failure) {
      if (!signal?.aborted) setError(errorText(failure, '搜索失败，请重试'))
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }

  function open(path: string) {
    close()
    navigate(path)
  }

  const shown = term ? (resolvedQuery === term ? items : []) : recent
  return <Modal title="搜索聊天" close={close}>
    <label className="search-field">
      <Search size={18} />
      <input ref={input} value={query} onChange={(event) => {
        const next = event.target.value
        setQuery(next)
        if (next.trim() === term) return
        currentSearch.current?.abort()
        setResolvedQuery('')
        setLoading(false)
        setError('')
        setCursor(null)
      }} aria-label="搜索会话标题" placeholder="输入会话标题" maxLength={200} />
    </label>
    <div className="dialog-results">
      {shown.map((item) => {
        const projectName = projectLabel(item.projectName, item.projectKind)
        return <InternalLink key={item.id} href={conversationUrl(item.id)}
          className="dialog-option" title={`${item.title} · ${projectName}`} navigate={open}>
          <MessageSquare size={17} aria-hidden="true" />
          <span className="conversation-list-label"><span>{item.title}</span><small>{projectName}</small></span>
        </InternalLink>
      })}
      {term && !error && (loading || resolvedQuery !== term) && <p className="dialog-status" role="status">正在搜索…</p>}
      {term && resolvedQuery === term && !loading && !error && !shown.length && <p className="dialog-status">没有匹配的会话</p>}
      {!term && !shown.length && <p className="dialog-status">还没有会话</p>}
      {error && <p className="dialog-status" role="alert">{error} <button className="text-button" type="button"
        onClick={() => setRetry((value) => value + 1)}>重试</button></p>}
      {term && !loading && !error && cursor && <button className="text-button" type="button"
        onClick={() => void loadMore()}>加载更多</button>}
    </div>
  </Modal>
}
