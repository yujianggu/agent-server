import {
  expertCapabilitiesSchema, expertDeleteSchema, expertDisableImpactSchema, expertFolderDeleteSchema, expertFolderSchema,
  expertFoldersSchema, expertMarketEntrySchema, expertMarketSchema, expertMarketTaxonomySchema, expertPublicationSchema, expertSchema,
  expertsSchema, expertSharesSchema, type ExpertFolderInput, type ExpertFolderUpdate, type ExpertInput,
  type ExpertPublicationInput, type ExpertUpdate,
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
  market: (signal: AbortSignal) => request('/experts/market', expertMarketSchema, { signal }),
  marketDetail: (id: string, signal: AbortSignal) => request(`/experts/market/${encodeURIComponent(id)}`, expertMarketEntrySchema, { signal }),
  marketTaxonomy: (signal: AbortSignal) => request('/experts/market/taxonomy', expertMarketTaxonomySchema, { signal }),
  shares: (id: string, signal: AbortSignal) => request(expertPath(id) + '/shares', expertSharesSchema, { signal }),
  share: (id: string, userId: string, shared: boolean) => request(expertPath(id) + '/shares', expertSharesSchema,
    write({ userId, shared }, 'PATCH')),
  publication: (id: string, signal: AbortSignal) => request(expertPath(id) + '/publication', expertPublicationSchema, { signal }),
  publish: (id: string, input: ExpertPublicationInput) => request(expertPath(id) + '/publication', expertPublicationSchema,
    write(input, 'PATCH')),
  savePublicationClassification: (id: string, categoryId: string) => request(expertPath(id) + '/publication/classification',
    expertPublicationSchema, write({ categoryId }, 'PATCH')),
  install: (id: string, installed: boolean, version?: number) => request(expertPath(id) + '/installation', expertDeleteSchema,
    write({ installed, version }, 'PATCH')),
  disableImpact: (id: string, signal: AbortSignal) => request(expertPath(id) + '/disable-impact', expertDisableImpactSchema, { signal }),
  availability: (id: string, enabled: boolean, reason?: string) => request(expertPath(id) + '/availability', expertSchema,
    write({ enabled, reason }, 'PATCH')),
  folders: (signal: AbortSignal) => request('/experts/folders', expertFoldersSchema, { signal }),
  folder: (reference: string, signal: AbortSignal) => request(folderPath(reference), expertFolderSchema, { signal }),
  createFolder: (input: ExpertFolderInput) => request('/experts/folders', expertFolderSchema, write(input)),
  updateFolder: (id: string, input: ExpertFolderUpdate) => request(folderPath(id), expertFolderSchema, write(input, 'PATCH')),
  removeFolder: (id: string) => request(folderPath(id), expertFolderDeleteSchema, { method: 'DELETE' }),
  remove: (id: string) => request(expertPath(id), expertDeleteSchema, { method: 'DELETE' }),
  pin: (id: string, pinned: boolean) => request(expertPath(id) + '/pin', expertSchema, write({ pinned }, 'PATCH')),
  capabilities: (signal: AbortSignal) => request('/experts/capabilities', expertCapabilitiesSchema, { signal }),
  create: (input: ExpertInput, key: string) => request('/experts', expertSchema, write(input, 'POST', key)),
  update: (id: string, input: ExpertUpdate) => request(expertPath(id), expertSchema, write(input, 'PATCH')),
}
