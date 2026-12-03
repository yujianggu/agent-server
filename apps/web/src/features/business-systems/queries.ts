import { useCallback, useEffect, useState } from 'react'
import { businessSystemDirectorySchema, type BusinessSystemDirectory } from '@agent-server/protocol'
import { errorText, request } from '../../api/client'

export type BusinessSystemDirectoryRequest = {
  data?: BusinessSystemDirectory
  error?: string
  reload: () => void
}

type Snapshot = Omit<BusinessSystemDirectoryRequest, 'reload'> & { workspaceKey: string }

export function useBusinessSystemDirectory(enabled: boolean, workspaceKey: string): BusinessSystemDirectoryRequest {
  const [result, setResult] = useState<Snapshot>()
  const [attempt, setAttempt] = useState(0)
  const reload = useCallback(() => setAttempt((value) => value + 1), [])

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    setResult({ workspaceKey })
    void request('/business-systems', businessSystemDirectorySchema, { signal, cache: 'no-store' }).then(
      (data) => { if (!signal.aborted) setResult({ workspaceKey, data }) },
      (failure: unknown) => {
        if (!signal.aborted) setResult({ workspaceKey, error: errorText(failure, '业务系统目录加载失败。') })
      },
    )
    return () => controller.abort()
  }, [attempt, enabled, workspaceKey])

  const current = enabled && result?.workspaceKey === workspaceKey ? result : undefined
  return { data: current?.data, error: current?.error, reload }
}
