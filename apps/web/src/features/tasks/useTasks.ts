import type { TaskDetail } from '@agent-server/protocol'
import { useCallback, useEffect, useState } from 'react'
import { ApiError, errorText } from '../../api/client'
import { taskApi } from './task-api'

type Load<T> = (key: string, signal: AbortSignal) => Promise<T>

function useTaskRequest<T>(key: string | undefined, load: Load<T>, revision: number, fallback: string, canonicalKey?: (data: T) => string) {
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>()

  useEffect(() => {
    if (!key) return
    const requestKey = key
    let controller: AbortController | undefined
    function read() {
      if (controller) return
      const pending = new AbortController()
      controller = pending
      void load(requestKey, pending.signal).then(
        (data) => { if (!pending.signal.aborted) setResult({ key: requestKey, data }) },
        (failure: unknown) => {
          const canKeepData = !(failure instanceof ApiError && [401, 403, 404].includes(failure.status))
          if (!pending.signal.aborted) setResult(previous => ({
            key: requestKey, data: canKeepData && previous?.key === requestKey ? previous?.data : undefined,
            error: errorText(failure, fallback),
          }))
        },
      ).finally(() => { controller = undefined })
    }

    read()
    const timer = window.setInterval(() => { if (!document.hidden) read() }, 4000)
    window.addEventListener('focus', read)
    return () => {
      controller?.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', read)
    }
  }, [key, load, revision, fallback])

  if (!key || !result) return
  if (result.key === key || (result.data && canonicalKey?.(result.data) === key)) return result
}

const loadDirectory = (_key: string, signal: AbortSignal) => taskApi.list(signal)
const taskId = (detail: TaskDetail) => detail.task.id

export function useTasks(enabled: boolean, selectedId?: string) {
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((value) => value + 1), [])
  const directory = useTaskRequest(enabled ? 'directory' : undefined, loadDirectory, revision, '任务列表加载失败')
  const selected = useTaskRequest(selectedId, taskApi.detail, revision, '任务详情加载失败', taskId)
  return { directory, selected, reload }
}
