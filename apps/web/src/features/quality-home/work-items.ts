import { useCallback, useEffect, useState } from 'react'
import {
  homeWorkItemSchema, homeWorkItemsSchema, type CreateHomeWorkItem, type HomeWorkItem,
} from '@agent-server/protocol'
import { errorText, request, write } from '../../api/client'

const path = '/home/work-items'

export function createWorkItem(input: CreateHomeWorkItem, key: string) {
  return request(path, homeWorkItemSchema, write(input, 'POST', key))
}

export function completeWorkItem(id: string, note: string) {
  return request(path + '/' + encodeURIComponent(id) + '/complete', homeWorkItemSchema, write({ note }))
}

export function useWorkItems(enabled: boolean) {
  const [snapshot, setSnapshot] = useState<{ items?: HomeWorkItem[]; error?: string }>({})
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision(value => value + 1), [])
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    setSnapshot(previous => ({ items: previous.items }))
    void request(path, homeWorkItemsSchema, { signal, cache: 'no-store' }).then(
      data => { if (!signal.aborted) setSnapshot({ items: data.items }) },
      failure => {
        if (!signal.aborted) setSnapshot(previous => ({ ...previous, error: errorText(failure, '个人工作项加载失败') }))
      },
    )
    return () => controller.abort()
  }, [enabled, revision])

  function saved(item: HomeWorkItem) {
    setSnapshot(previous => ({ items: [item, ...(previous.items ?? []).filter(other => other.id !== item.id)] }))
    reload()
  }
  return { items: enabled ? snapshot.items : undefined, error: enabled ? snapshot.error : undefined, reload, saved }
}
