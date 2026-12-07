import { marketItemsSchema, marketSourcesSchema, type MarketKind } from '@agent-server/protocol'
import { request } from '../../api/client'

interface MarketFilters {
  kind: MarketKind
  sourceCode?: string
  category?: string
  q?: string
  cursor?: string
}

export const marketApi = {
  sources: (kind: MarketKind, signal?: AbortSignal) => request('/market/sources?' + new URLSearchParams({ kind }), marketSourcesSchema, { signal }),
  items: ({ kind, sourceCode, category, q, cursor }: MarketFilters, signal?: AbortSignal) => {
    const params = new URLSearchParams({ kind, limit: '24' })
    if (sourceCode) params.set('sourceCode', sourceCode)
    if (category) params.set('category', category)
    if (q) params.set('q', q)
    if (cursor) params.set('cursor', cursor)
    return request('/market/items?' + params, marketItemsSchema, { signal })
  },
}
