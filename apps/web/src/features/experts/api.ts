import {
  expertCapabilitiesSchema, expertDeleteSchema, expertFolderSchema, expertFoldersSchema, expertSchema, expertsSchema,
  type ExpertFolderInput, type ExpertInput, type ExpertUpdate,
} from '@agent-server/protocol'
import { request, write } from '../../api/client'

function expertPath(id: string) {
  return `/experts/${encodeURIComponent(id)}`
}

function folderPath(id: string) {
  return `/experts/folders/${encodeURIComponent(id)}`
}

export const expertApi = {
  list: (signal: AbortSignal) => request('/experts', expertsSchema, { signal }),
  detail: (id: string, signal: AbortSignal) => request(expertPath(id), expertSchema, { signal }),
  folders: (signal: AbortSignal) => request('/experts/folders', expertFoldersSchema, { signal }),
  createFolder: (input: ExpertFolderInput) => request('/experts/folders', expertFolderSchema, write(input)),
  renameFolder: (id: string, input: ExpertFolderInput) => request(folderPath(id), expertFolderSchema, write(input, 'PATCH')),
  removeFolder: (id: string) => request(folderPath(id), expertDeleteSchema, { method: 'DELETE' }),
  remove: (id: string) => request(expertPath(id), expertDeleteSchema, { method: 'DELETE' }),
  pin: (id: string, pinned: boolean) => request(expertPath(id) + '/pin', expertSchema, write({ pinned }, 'PATCH')),
  capabilities: (signal: AbortSignal) => request('/experts/capabilities', expertCapabilitiesSchema, { signal }),
  create: (input: ExpertInput, key: string) => request('/experts', expertSchema, write(input, 'POST', key)),
  update: (id: string, input: ExpertUpdate) => request(expertPath(id), expertSchema, write(input, 'PATCH')),
}
