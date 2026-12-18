import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { request } from '../../api/client'
import { useProjectRequest } from '../projects/queries'

export function useInstallationDirectory<T extends { total: number }, F extends Record<string, string>>(
  path: string, schema: { parse(value: unknown): T }, initialFilters: F, failure: string,
) {
  const [query, setQuery] = useState({ filters: initialFilters, page: 1, pageSize: 10 })
  const table = useRef<HTMLDivElement>(null)
  const load = useCallback((signal: AbortSignal) => {
    const params = new URLSearchParams({ page: String(query.page), pageSize: String(query.pageSize) })
    for (const [key, value] of Object.entries(query.filters)) if (value) params.set(key, value)
    return request(path + '?' + params, schema, { signal, cache: 'no-store' })
  }, [path, query, schema])
  const result = useProjectRequest(load, failure)
  const page = result.data ? Math.min(query.page, Math.max(1, Math.ceil(result.data.total / query.pageSize))) : query.page
  useEffect(() => {
    if (page !== query.page) setQuery(previous => ({ ...previous, page }))
  }, [page, query.page])
  useLayoutEffect(() => {
    if (table.current) table.current.scrollTop = 0
  }, [query])

  return {
    ...result, table,
    apply: (filters: F) => setQuery(previous => ({ ...previous, filters, page: 1 })),
    pagination: {
      ...query, page, total: result.data?.total, disabled: result.loading || !result.data,
      selectPage: (next: number) => setQuery(previous => ({ ...previous, page: next })),
      selectPageSize: (pageSize: number) => setQuery(previous => ({ ...previous, pageSize, page: 1 })),
    },
  }
}
