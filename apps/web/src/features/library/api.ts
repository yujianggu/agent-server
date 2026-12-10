import {
  libraryIdSchema, libraryItemSchema, libraryItemsSchema, libraryMembersSchema, libraryObjectsSchema, libraryPreviewSchema,
  librarySourceSchema, librarySourcesSchema, librarySpaceSchema,
  type AddLibraryItemInput, type CreateLibrarySpaceInput, type LibraryItem, type LibraryView, type UpdateLibraryOverviewInput,
} from '@agent-server/protocol'
import { ApiError, apiRoot, readError, request, sessionHeaders, watchAuthentication, write } from '../../api/client'

export type LibraryQuery = {
  view?: LibraryView
  sourceId?: string
  spaceId?: string
  q?: string
  type?: LibraryItem['type'] | readonly LibraryItem['type'][]
  cursor?: string
  limit?: number
}

const sourcePath = (id: string) => `/library/sources/${encodeURIComponent(id)}`
const spacePath = (id: string) => `/library/spaces/${encodeURIComponent(id)}`
const filePath = (id: string) => `/library/files/${encodeURIComponent(id)}`

function queryString(values: Record<string, string | number | readonly string[] | undefined>) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue
    if (typeof value === 'string' || typeof value === 'number') params.set(key, String(value))
    else for (const entry of value) params.append(key, entry)
  }
  return `?${params}`
}

const feishuStatus = { parse(value: unknown) {
  if (typeof value === 'object' && value !== null && 'connected' in value && typeof value.connected === 'boolean') return value.connected
  throw new ApiError(502, 'INVALID_RESPONSE', '无法读取飞书连接状态')
} }

const feishuRedirect = { parse(value: unknown) {
  if (typeof value === 'object' && value !== null && 'url' in value && typeof value.url === 'string') {
    const url = URL.canParse(value.url) ? new URL(value.url) : undefined
    if (url?.origin === 'https://accounts.feishu.cn' && url.pathname === '/open-apis/authen/v1/authorize'
      && !url.username && !url.password) return url.href
  }
  throw new ApiError(502, 'INVALID_RESPONSE', '无法验证飞书授权地址')
} }

const resourceId = { parse(value: unknown) {
  const parsed = libraryIdSchema.safeParse(typeof value === 'object' && value !== null && 'id' in value ? value.id : undefined)
  if (parsed.success) return parsed.data
  throw new ApiError(502, 'INVALID_RESPONSE', '无法读取资料空间状态')
} }

export const libraryApi = {
  sources: (signal?: AbortSignal) => request('/library/sources', librarySourcesSchema, { signal }),
  source: (id: string, signal?: AbortSignal) => request(sourcePath(id), librarySourceSchema, { signal }),
  members: (sourceId: string, signal?: AbortSignal) => request('/library/members' + queryString({ sourceId }), libraryMembersSchema, { signal }),
  space: (id: string, signal?: AbortSignal) => request(spacePath(id), librarySpaceSchema, { signal }),
  create: (input: CreateLibrarySpaceInput, key?: string) => request('/library/spaces', librarySpaceSchema, write(input, 'POST', key)),
  rename: (id: string, name: string) => request(spacePath(id), librarySpaceSchema, write({ name }, 'PATCH')),
  archive: (id: string) => request(spacePath(id), resourceId, { method: 'DELETE' }),
  overview: (id: string, input: UpdateLibraryOverviewInput) => request(spacePath(id) + '/overview', librarySpaceSchema, write(input, 'PATCH')),
  items: (query: LibraryQuery = {}, signal?: AbortSignal) => request('/library/files' + queryString({ ...query, view: query.view ?? 'all' }), libraryItemsSchema, { signal }),
  item: (id: string, signal?: AbortSignal) => request(filePath(id), libraryItemSchema, { signal }),
  openOriginal: (id: string) => request(filePath(id) + '/open', resourceId, { method: 'POST' }),
  add: (input: AddLibraryItemInput, key?: string) => request('/library/files', libraryItemSchema, write(input, 'POST', key)),
  place: (id: string, spaceId: string | null, fromSpaceId?: string) => request(filePath(id) + '/space', libraryItemSchema, write({ spaceId, fromSpaceId }, 'PATCH')),
  preview: (id: string, signal?: AbortSignal) => request(filePath(id) + '/preview', libraryPreviewSchema, { signal }),
  objects: (sourceId: string, input: { prefix?: string; cursor?: string } = {}, signal?: AbortSignal) =>
    request(sourcePath(sourceId) + '/objects' + queryString(input), libraryObjectsSchema, { signal }),
  feishuStatus: (signal?: AbortSignal) => request('/library/feishu/status', feishuStatus, { signal }),
  authorizeFeishu: () => request('/library/feishu/authorize', feishuRedirect, write({})),

  async download(id: string) {
    const checkAuthentication = watchAuthentication()
    const response = await fetch(apiRoot + filePath(id) + '/download', {
      credentials: 'same-origin', headers: sessionHeaders(),
    })
    if (!response.ok) {
      const error = await readError(response)
      checkAuthentication(error)
      throw error
    }
    return response.blob()
  },
}
