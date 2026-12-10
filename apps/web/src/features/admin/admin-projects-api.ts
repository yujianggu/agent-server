import { adminProjectSchema, adminProjectsSchema, type AdminProjectStatus } from '@agent-server/protocol'
import { request } from '../../api/client'

export type AdminProjectFilters = { keyword: string; status: AdminProjectStatus }

const resource = '/admin/projects'

export const adminProjectsApi = {
  list: (filters: AdminProjectFilters, page: number, pageSize: number, signal: AbortSignal) => {
    const params = new URLSearchParams({ ...filters, page: String(page), pageSize: String(pageSize) })
    return request(resource + '?' + params, adminProjectsSchema, { signal, cache: 'no-store' })
  },
  detail: (id: string, signal: AbortSignal) =>
    request(resource + '/' + encodeURIComponent(id), adminProjectSchema, { signal, cache: 'no-store' }),
}
