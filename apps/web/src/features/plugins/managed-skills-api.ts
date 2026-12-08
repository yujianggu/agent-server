import {
  managedSkillCatalogSchema, managedSkillDetailSchema, managedSkillIdResponseSchema, managedSkillInstallationSchema,
  managedSkillInstallationsSchema, managedSkillListSchema, managedSkillPublicationSchema, managedSkillSchema,
  managedSkillSourcesSchema, managedSkillVersionSchema,
  type ManagedSkillApprovalInput, type ManagedSkillCreateInput, type ManagedSkillInstallInput,
  type ManagedSkillPublishInput, type ManagedSkillSaveSourcesInput, type ManagedSkillSourcesView, type ManagedSkillUpdateInput,
} from '@agent-server/protocol'
import { apiRoot, readError, request, sessionHeaders, watchAuthentication, write } from '../../api/client'

export function managedPackageApi(root: '/skills' | '/plugins') {
  const packagePath = (id: string) => root + '/' + encodeURIComponent(id)
  return {
    mine: (signal?: AbortSignal) => request(root + '/mine', managedSkillListSchema, { signal }),
    create: (input: ManagedSkillCreateInput) => request(root, managedSkillSchema, write(input)),
    detail: (id: string, signal?: AbortSignal) => request(packagePath(id) + '/detail', managedSkillDetailSchema, { signal }),
    update: (id: string, input: ManagedSkillUpdateInput) => request(packagePath(id), managedSkillSchema, write(input, 'PATCH')),
    remove: (id: string) => request(packagePath(id), managedSkillIdResponseSchema, { method: 'DELETE' }),
    sources: (id: string, { view, version }: { view: ManagedSkillSourcesView; version?: number }, signal?: AbortSignal) => {
      const query = new URLSearchParams({ view })
      if (version !== undefined) query.set('version', String(version))
      return request(packagePath(id) + '/sources?' + query, managedSkillSourcesSchema, { signal })
    },
    trialPackage: async (id: string, commit: string, signal?: AbortSignal) => {
      const checkAuthentication = watchAuthentication(signal)
      const response = await fetch(apiRoot + packagePath(id) + '/trial-package?' + new URLSearchParams({ commit }), {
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
      request(packagePath(id) + '/sources', managedSkillSourcesSchema, write(input, 'PUT')),
    makeVersion: (id: string, input: ManagedSkillApprovalInput) =>
      request(packagePath(id) + '/versions', managedSkillVersionSchema, write(input)),
    publish: (id: string, input: ManagedSkillPublishInput) =>
      request(packagePath(id) + '/publication', managedSkillPublicationSchema, write(input, 'PUT')),
    unlist: (id: string) => request(packagePath(id) + '/publication', managedSkillIdResponseSchema, { method: 'DELETE' }),
    install: (id: string, input: ManagedSkillInstallInput) =>
      request(packagePath(id) + '/installation', managedSkillInstallationSchema, write(input, 'PUT')),
    uninstall: (id: string) => request(packagePath(id) + '/installation', managedSkillIdResponseSchema, { method: 'DELETE' }),
    installations: (signal?: AbortSignal) => request(root + '/installations', managedSkillInstallationsSchema, { signal }),
    catalog: ({ q, category, cursor }: { q?: string; category?: string; cursor?: string }, signal?: AbortSignal) => {
      const query = new URLSearchParams({ limit: '24' })
      if (q) query.set('q', q)
      if (category) query.set('category', category)
      if (cursor) query.set('cursor', cursor)
      return request(root + '/market?' + query, managedSkillCatalogSchema, { signal })
    },
  }
}

export const managedSkillsApi = managedPackageApi('/skills')
