import { marketExclusionsSchema, marketSyncRecordSchema, marketSyncTaskSchema, marketSyncTasksSchema, repositorySkillSourcesSchema } from '@agent-server/protocol'
import { request, write } from '../../api/client'

const root = (code: string) => '/admin/market/sources/' + encodeURIComponent(code)
const tasks = (code: string) => root(code) + '/sync-tasks'
const exclusions = (code: string) => root(code) + '/exclusions'
const excludedCode = marketExclusionsSchema.shape.items.element.pick({ skillCode: true })

export type TaskQuery = { page: number; limit: number; status: string; operator: string; from: string; to: string }
export type SyncAction = { force: true } | { retryId: string }

export const syncApi = {
  tasks(code: string, query: TaskQuery, signal: AbortSignal) {
    const params = new URLSearchParams()
    for (const [field, value] of Object.entries(query)) {
      if (value !== '') params.set(field, String(value))
    }
    return request(tasks(code) + '?' + params, marketSyncTasksSchema, { signal, cache: 'no-store' })
  },
  record: (code: string, id: string, signal: AbortSignal) =>
    request(tasks(code) + '/' + encodeURIComponent(id), marketSyncRecordSchema, { signal, cache: 'no-store' }),
  preview: (code: string, itemId: string, version: number, signal: AbortSignal) =>
    request(root(code) + '/items/' + encodeURIComponent(itemId) + '/sources?' + new URLSearchParams({ version: String(version) }),
      repositorySkillSourcesSchema, { signal, cache: 'no-store' }),
  start: (code: string, action?: SyncAction) => {
    const path = action && 'retryId' in action ? '/' + encodeURIComponent(action.retryId) + '/retry' : ''
    return request(tasks(code) + path, marketSyncTaskSchema, write(action && 'force' in action ? { force: true } : {}))
  },
  exclusions: (code: string, signal: AbortSignal) =>
    request(exclusions(code), marketExclusionsSchema, { signal, cache: 'no-store' }),
  exclude: (code: string, skillCode: string, reason: string) =>
    request(exclusions(code), excludedCode, write({ skillCode, ...(reason ? { reason } : {}) })),
  restore: (code: string, skillCode: string) =>
    request(exclusions(code) + '?' + new URLSearchParams({ skillCode }), excludedCode, { method: 'DELETE' }),
}
