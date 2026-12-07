import {
  managedSkillCatalogSchema, managedSkillDetailSchema, managedSkillIdResponseSchema, managedSkillInstallationSchema,
  managedSkillInstallationsSchema, managedSkillListSchema, managedSkillPublicationSchema, managedSkillSchema,
  managedSkillSourcesSchema, managedSkillVersionSchema,
  type ManagedSkillApprovalInput, type ManagedSkillCreateInput, type ManagedSkillInstallInput,
  type ManagedSkillPublishInput, type ManagedSkillSaveSourcesInput, type ManagedSkillSourcesView, type ManagedSkillUpdateInput,
} from '@agent-server/protocol'
import { apiRoot, readError, request, sessionHeaders, watchAuthentication, write } from '../../api/client'

const skillPath = (id: string) => '/skills/' + encodeURIComponent(id)

export const managedSkillsApi = {
  mine: (signal?: AbortSignal) => request('/skills/mine', managedSkillListSchema, { signal }),
  create: (input: ManagedSkillCreateInput) => request('/skills', managedSkillSchema, write(input)),
  detail: (id: string, signal?: AbortSignal) => request(skillPath(id) + '/detail', managedSkillDetailSchema, { signal }),
  update: (id: string, input: ManagedSkillUpdateInput) => request(skillPath(id), managedSkillSchema, write(input, 'PATCH')),
  remove: (id: string) => request(skillPath(id), managedSkillIdResponseSchema, { method: 'DELETE' }),
  sources: (id: string, { view, version }: { view: ManagedSkillSourcesView; version?: number }, signal?: AbortSignal) => {
    const query = new URLSearchParams({ view })
    if (version !== undefined) query.set('version', String(version))
    return request(skillPath(id) + '/sources?' + query, managedSkillSourcesSchema, { signal })
  },
  trialPackage: async (id: string, commit: string, signal?: AbortSignal) => {
    const checkAuthentication = watchAuthentication(signal)
    const response = await fetch(apiRoot + skillPath(id) + '/trial-package?' + new URLSearchParams({ commit }), {
      credentials: 'same-origin', headers: sessionHeaders(), signal,
    })
    if (!response.ok) {
      const error = await readError(response)
      checkAuthentication(error)
      throw error
    }
    return response.blob()
  },
  saveSources: (id: string, input: ManagedSkillSaveSourcesInput) =>
    request(skillPath(id) + '/sources', managedSkillSourcesSchema, write(input, 'PUT')),
  makeVersion: (id: string, input: ManagedSkillApprovalInput) =>
    request(skillPath(id) + '/versions', managedSkillVersionSchema, write(input)),
  publish: (id: string, input: ManagedSkillPublishInput) =>
    request(skillPath(id) + '/publication', managedSkillPublicationSchema, write(input, 'PUT')),
  unlist: (id: string) => request(skillPath(id) + '/publication', managedSkillIdResponseSchema, { method: 'DELETE' }),
  install: (id: string, input: ManagedSkillInstallInput) =>
    request(skillPath(id) + '/installation', managedSkillInstallationSchema, write(input, 'PUT')),
  uninstall: (id: string) => request(skillPath(id) + '/installation', managedSkillIdResponseSchema, { method: 'DELETE' }),
  installations: (signal?: AbortSignal) => request('/skills/installations', managedSkillInstallationsSchema, { signal }),
  catalog: ({ q, category, cursor }: { q?: string; category?: string; cursor?: string }, signal?: AbortSignal) => {
    const query = new URLSearchParams({ limit: '24' })
    if (q) query.set('q', q)
    if (category) query.set('category', category)
    if (cursor) query.set('cursor', cursor)
    return request('/skills/market?' + query, managedSkillCatalogSchema, { signal })
  },
}
