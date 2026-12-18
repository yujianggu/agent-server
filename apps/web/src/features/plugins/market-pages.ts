import type { Page } from '@agent-server/protocol'

// Each set of market filters owns its page count. A refresh must use the
// cursors returned by the new listing, since publications can move between pages.
export function createMarketPageLoader<T>(
  load: (cursor: string | undefined, signal: AbortSignal) => Promise<Page<T>>,
) {
  let depth = 1
  return async (cursor: string | undefined, signal: AbortSignal): Promise<Page<T>> => {
    signal.throwIfAborted()
    const target = cursor ? 1 : depth
    const items: T[] = []
    let nextCursor: string | null = cursor ?? null
    let count = 0
    do {
      const page = await load(nextCursor ?? undefined, signal)
      signal.throwIfAborted()
      items.push(...page.items)
      nextCursor = page.nextCursor
      count++
    } while (nextCursor && count < target)
    depth = cursor ? depth + 1 : count
    return { items, nextCursor }
  }
}
