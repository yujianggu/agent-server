import { workDirectoryListSchema } from '@agent-server/protocol'
import { request, write } from '../../api/client'

const root = '/admin/work-directories'
const recordPath = (id: string) => root + '/' + encodeURIComponent(id)

export const workDirectoryApi = {
  list: (signal: AbortSignal) => request(root, workDirectoryListSchema, { signal, cache: 'no-store' }),
  create: (dirTypeCode: string, directoryPath: string) => request(root, workDirectoryListSchema, write({ dirTypeCode, directoryPath })),
  update: (id: string, dirTypeCode: string, directoryPath: string) => request(recordPath(id), workDirectoryListSchema,
    write({ dirTypeCode, directoryPath }, 'PUT')),
  remove: (id: string) => request(recordPath(id), workDirectoryListSchema, { method: 'DELETE' }),
}
