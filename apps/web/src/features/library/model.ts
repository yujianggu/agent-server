import { libraryReferenceSchema } from '@agent-server/protocol'

export type LibraryView = 'all' | 'mine' | 'recent'

export type LibraryLocation = {
  view: LibraryView
  sourceId?: string
  spaceId?: string
  itemId?: string
}

export function isLibraryRoute(route: string) {
  return /^\/library(?:[/?]|$)/.test(route)
}

export function libraryRoute(route: string): LibraryLocation {
  const [path, search] = route.split('?', 2)
  const value = new URLSearchParams(search).get('view')
  const view = value === 'mine' || value === 'recent' ? value : 'all'
  const match = /^\/library\/(sources|spaces|items)\/([^/]+)\/?$/.exec(path ?? '')
  if (!match) return { view }
  try {
    const id = decodeURIComponent(match[2]!)
    if (match[1] === 'sources') return { view, sourceId: id }
    if (match[1] === 'spaces') return { view, spaceId: id }
    return { view, itemId: id }
  } catch {
    return { view }
  }
}

export function libraryDirectoryUrl(view: LibraryView = 'all') {
  return view === 'all' ? '/library' : `/library?view=${view}`
}

export const librarySourceUrl = (id: string) => `/library/sources/${encodeURIComponent(id)}`
export const librarySpaceUrl = (id: string) => `/library/spaces/${encodeURIComponent(id)}`
export const libraryItemUrl = (id: string) => `/library/items/${encodeURIComponent(id)}`

export function libraryItemReference(url: string) {
  const match = /^\/library\/items\/([^/?#]+)$/.exec(url)
  return match && libraryReferenceSchema.safeParse(match[1]).success ? match[1] : undefined
}

export function libraryReferenceIds(markdown: string) {
  const ids = [...markdown.matchAll(/\]\((\/library\/items\/[^)\s]+)\)/g)]
    .map((match) => libraryItemReference(match[1]!)).filter((id): id is string => id !== undefined)
  return [...new Set(ids)]
}

export const libraryViews = [
  ['all', '全部'], ['mine', '我的条目'], ['recent', '最近使用'],
] as const

export const libraryFileTypes = {
  document: '文档', spreadsheet: '电子表格', base: '多维表格', image: '图像',
  slides: '幻灯片', site: '站点', markdown: 'Markdown', text: '文本', file: '文件',
} as const

export const libraryViewsTitle = { all: '全部资料', mine: '我的条目', recent: '最近使用' } as const

export function encodeLibraryBytes(bytes: Uint8Array) {
  const chunks: string[] = []
  const chunkSize = 32_768
  for (let start = 0; start < bytes.length; start += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(start, start + chunkSize)))
  }
  return btoa(chunks.join(''))
}
