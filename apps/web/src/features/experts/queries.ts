import { useCallback, useEffect, useState } from 'react'
import { errorText } from '../../api/client'

type Snapshot<T, Key> = { key: Key; data?: T; error?: string }

export function useExpertRequest<T, Key>(
  enabled: boolean,
  key: Key,
  load: (key: Key, signal: AbortSignal) => Promise<T>,
  fallback: string,
) {
  const [snapshot, setSnapshot] = useState<Snapshot<T, Key>>()
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((value) => value + 1), [])

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    setSnapshot((previous) => previous?.key === key ? { key, data: previous?.data } : undefined)
    load(key, signal).then(
      (data) => { if (!signal.aborted) setSnapshot({ key, data }) },
      (error: unknown) => { if (!signal.aborted) setSnapshot({ key, error: errorText(error, fallback) }) },
    )
    return () => controller.abort()
  }, [enabled, fallback, key, load, revision])

  const current = snapshot?.key === key ? snapshot : undefined
  const accept = (data: T) => setSnapshot({ key, data })
  const update = (apply: (data: T) => T) => setSnapshot(previous => previous?.key === key && previous.data !== undefined
    ? { ...previous, data: apply(previous.data) } : previous)
  return { data: current?.data, error: current?.error, reload, accept, update }
}
