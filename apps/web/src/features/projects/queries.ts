import { useCallback, useEffect, useRef, useState } from 'react'
import type { Page } from '@agent-server/protocol'
import { api, errorText } from '../../api/client'

export function useProjectRequest<T>(load: (signal: AbortSignal) => Promise<T>, fallback: string, revision = 0, enabled = true) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ load: typeof load; data?: T; error: string; loading: boolean }>()
  const reload = useCallback(() => setAttempt((value) => value + 1), [])
  const updateData = useCallback((update: (data: T) => T) => {
    setResult(current => current?.load === load && current.data !== undefined
      ? { ...current, data: update(current.data) } : current)
  }, [load])

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    setResult((previous) => ({ load, data: previous?.load === load ? previous.data : undefined, error: '', loading: true }))
    load(signal).then((data) => {
      if (!signal.aborted) setResult({ load, data, error: '', loading: false })
    }, (failure: unknown) => {
      if (!signal.aborted) setResult({ load, error: errorText(failure, fallback), loading: false })
    })
    return () => controller.abort()
  }, [attempt, enabled, fallback, load, revision])

  const current = result?.load === load ? result : undefined
  return { data: current?.data, error: current?.error ?? '', loading: current?.loading ?? enabled, reload, updateData }
}

export function useProjects(active: boolean) {
  const [pins, setPins] = useState<Record<string, { pinned: boolean; version: number }>>({})
  const writeVersion = useRef(0)
  const load = useCallback(async (signal: AbortSignal) => {
    const version = writeVersion.current
    const projects = await api.projects(signal)
    if (!signal.aborted) {
      // A directory read can replace only pin states confirmed before it started.
      setPins((previous) => Object.fromEntries(Object.entries(previous).filter(([, pin]) => pin.version > version)))
    }
    return projects
  }, [])
  const { data, error, loading, reload } = useProjectRequest(load, '项目列表加载失败', 0, active)
  const items = data?.map((project) => {
    const pin = pins[project.id]
    return pin ? { ...project, pinned: pin.pinned } : project
  })

  function applyPin(id: string, pinned: boolean) {
    const version = ++writeVersion.current
    setPins((previous) => ({ ...previous, [id]: { pinned, version } }))
  }

  const pinStatus = (id: string) => pins[id]?.pinned ?? items?.find((project) => project.id === id)?.pinned
  return { directory: { items, error, loading, reload }, applyPin, pinStatus }
}

export function useProjectPages<T>(
  load: (cursor: string | undefined, signal: AbortSignal) => Promise<Page<T>>,
  fallback: string,
  revision = 0,
  enabled = true,
) {
  const first = useCallback((signal: AbortSignal) => load(undefined, signal), [load])
  const result = useProjectRequest(first, fallback, revision, enabled)
  const [more, setMore] = useState<{ first: Page<T>; page?: Page<T>; error: string; loading: boolean }>()
  const scope = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    scope.current = controller
    return () => controller.abort()
  }, [result.data])

  const extra = more?.first === result.data ? more : undefined
  const page = extra?.page ?? result.data

  async function loadMore() {
    const signal = scope.current?.signal
    const cursor = page?.nextCursor
    const current = result.data
    if (!signal || signal.aborted || !page || !cursor || !current || extra?.loading) return
    setMore({ first: current, page, error: '', loading: true })
    try {
      const next = await load(cursor, signal)
      if (!signal.aborted) {
        setMore({ first: current, page: { items: [...page.items, ...next.items], nextCursor: next.nextCursor }, error: '', loading: false })
      }
    } catch (failure) {
      if (!signal.aborted) setMore({ first: current, page, error: errorText(failure, fallback), loading: false })
    }
  }

  return { ...result, page, moreError: extra?.error ?? '', moreLoading: extra?.loading ?? false, loadMore }
}
