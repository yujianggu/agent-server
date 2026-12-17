import { useCallback, useEffect, useRef, useState } from 'react'
import type { ManagedSkillDetail, PublicationOperation } from '@agent-server/protocol'
import { ApiError } from '../../api/client'
import { notifyManagedSkillsChanged } from './managed-skill-events'
import { managedPluginsApi } from './managed-plugins-api'
import { managedSkillsApi } from './managed-skills-api'

export function publicationActive(operation?: PublicationOperation | null) {
  return operation?.status === 'pending' || operation?.status === 'running' || operation?.status === 'git_completed'
}

export function usePublicationOperation(workspaceKey: string, kind: 'skill' | 'plugin', detail: ManagedSkillDetail) {
  const api = kind === 'plugin' ? managedPluginsApi : managedSkillsApi
  const { id, workId } = detail.skill
  const [operation, setOperation] = useState<PublicationOperation | null>()
  const [error, setError] = useState('')
  const [cancelError, setCancelError] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [revision, setRevision] = useState(0)
  const inFlight = useRef<AbortController>(undefined)
  const last = useRef<PublicationOperation | null>(null)
  const reload = useCallback(() => setRevision(current => current + 1), [])
  const notify = useCallback(() => notifyManagedSkillsChanged(workspaceKey, undefined, kind), [kind, workspaceKey])

  // SkillDetail is keyed by permanent work ID. A fresh detail (including a
  // cross-tab change) rechecks the journal even if an earlier poll had stopped.
  useEffect(() => {
    if (!workId || cancelling) return
    const controller = new AbortController()
    const { signal } = controller
    inFlight.current = controller
    let timeout: ReturnType<typeof setTimeout> | undefined
    async function read() {
      try {
        const next = await api.publicationOperation(id, workId, signal)
        if (signal.aborted) return
        const previous = last.current
        last.current = next
        setOperation(next)
        setError('')
        if (!publicationActive(next) || next?.requestId !== previous?.requestId) setCancelError('')
        if (next && publicationActive(next)) {
          const delay = next.lastError && next.status !== 'running' && next.nextAttemptAt ? Date.parse(next.nextAttemptAt) - Date.now() : 0
          timeout = setTimeout(read, Math.max(1000, Math.min(delay, 10_000)))
        } else if (publicationActive(previous) || (next?.status === 'completed' && previous?.requestId !== next.requestId
          && detail.published?.version !== next.version)) {
          // The operation and the public listing are independent reads.
          notify()
        }
      } catch (failure) {
        if (signal.aborted) return
        setError('无法读取发布进度。')
        if (publicationActive(last.current) && !(failure instanceof ApiError && [401, 403, 404].includes(failure.status))) {
          timeout = setTimeout(read, 5000)
        }
      }
    }
    void read()
    return () => { controller.abort(); clearTimeout(timeout) }
  }, [api, id, workId, detail, revision, cancelling, notify])

  function accepted(next: PublicationOperation | null) {
    // Invalidate older GETs before applying a confirmed write.
    inFlight.current?.abort()
    last.current = next
    setOperation(next)
    setError('')
    reload()
    notify()
  }

  async function cancel() {
    if (!operation || !publicationActive(operation) || cancelling) return
    inFlight.current?.abort()
    setCancelError('')
    setCancelling(true)
    try {
      accepted(await api.cancelPublication(id, operation.requestId, workId))
    } catch {
      setCancelError('取消发布未确认，请核对最新进度。')
      notify()
    } finally {
      setCancelling(false)
    }
  }

  return { operation, error: error || cancelError, cancelling, cancel, accepted, reload, active: publicationActive(operation) }
}

function publicationError(code: string | null) {
  switch (code) {
    case 'SKILL_GIT_UNAVAILABLE':
    case 'PLUGIN_GIT_UNAVAILABLE': return '发布仓库暂时不可用。'
    case 'SKILL_MARKET_CATEGORY_UNAVAILABLE':
    case 'PLUGIN_MARKET_CATEGORY_UNAVAILABLE': return '原分类已停用，请重新选择分类。'
    case 'MARKET_SKILL_CODE_CONFLICT':
    case 'MARKET_PLUGIN_CODE_CONFLICT': return '市场已有同代号的作品。'
    case 'MARKET_OFFICIAL_SOURCE_DISABLED': return '官方来源已停用。'
    default: return '请检查版本、分类和官方来源。'
  }
}

function publicationLabel(status: PublicationOperation['status'], updating: boolean) {
  switch (status) {
    case 'failed': return '发布失败'
    case 'cancelled': return '已取消发布'
    case 'superseded': return '发布请求已失效'
    case 'completed': return '已发布'
    default: return updating ? '更新发布中' : '发布中'
  }
}

export function PublicationStatus({ operation, publishedVersion, error, cancelling, reload, retry, cancel }: {
  operation?: PublicationOperation | null
  publishedVersion?: number
  error?: string
  cancelling?: boolean
  reload: () => void
  retry?: () => void
  cancel: () => void
}) {
  const visible = operation && (operation.status !== 'completed' || operation.version === publishedVersion)
  if (!error && !visible) return null
  const active = publicationActive(operation)
  const retryAt = active && operation?.lastError && operation.status !== 'running' ? operation.nextAttemptAt : null
  return <div className="publication-operation" aria-label="发布进度" role="region">
    {visible && <div role="status">
      <strong>v{operation.version} {publicationLabel(operation.status, !!publishedVersion)}</strong>
      {retryAt && <span>{publicationError(operation.lastError)}已尝试 {operation.attemptCount} 次，等待重试。
        下次尝试时间为 <time dateTime={retryAt}>{new Date(retryAt).toLocaleString()}</time>。</span>}
      {active && !retryAt && <span>可以离开此页，稍后回来查看进度。</span>}
      {operation.status === 'failed' && <span>{publicationError(operation.lastError)}</span>}
      {active && <button type="button" className="text-button" disabled={cancelling}
        onClick={cancel}>{cancelling ? '正在取消…' : '取消发布'}</button>}
      {operation.status === 'failed' && retry && <button type="button" className="text-button" onClick={retry}>重试发布</button>}
    </div>}
    {error && <div role="alert">{error}<button type="button" className="text-button" onClick={reload}>重新读取</button></div>}
  </div>
}
