import {
  managedSkillCatalogSchema, managedSkillDetailSchema, managedSkillIdResponseSchema, managedSkillInstallationSchema,
  managedSkillInstallationsSchema, managedSkillListSchema, managedSkillPublicationSchema, managedSkillSchema,
  managedSkillSourcesSchema, managedSkillVersionSchema, projectSkillInstallationsSchema, skillMarketCategoriesSchema, systemSkillInstallationsSchema,
  type ManagedSkillApprovalInput, type ManagedSkillCreateInput, type ManagedSkillInstallInput,
  type ManagedSkillPublishInput, type ManagedSkillSaveSourcesInput, type ManagedSkillSourcesView, type ManagedSkillUpdateInput,
} from '@agent-server/protocol'
import { apiRoot, readError, request, sessionHeaders, watchAuthentication, write } from '../../api/client'

function installationScope(projectId?: string) {
  return projectId === undefined ? '' : '?' + new URLSearchParams({ projectId })
}

export function managedPackageApi(root: '/skills' | '/plugins') {
  const packagePath = (id: string) => root + '/' + encodeURIComponent(id)
  return {
    mine: (signal?: AbortSignal) => request(root + '/mine', managedSkillListSchema, { signal }),
    create: (input: ManagedSkillCreateInput) => request(root, managedSkillSchema, write(input)),
    detail: (id: string, signal?: AbortSignal, projectId?: string) =>
      request(packagePath(id) + '/detail' + installationScope(projectId), managedSkillDetailSchema, { signal }),
    update: (id: string, input: ManagedSkillUpdateInput) => request(packagePath(id), managedSkillSchema, write(input, 'PATCH')),
    remove: (id: string) => request(packagePath(id), managedSkillIdResponseSchema, { method: 'DELETE' }),
    sources: (id: string, { view, version, projectId }: { view: ManagedSkillSourcesView; version?: number; projectId?: string }, signal?: AbortSignal) => {
      const query = new URLSearchParams({ view })
      if (projectId !== undefined) query.set('projectId', projectId)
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
    unlist: (id: string) => request(packagePath(id) + '/publication', managedSkillIdResponseSchema, { method: 'DELETE' }),
    install: (id: string, input: ManagedSkillInstallInput, projectId?: string) =>
      request(packagePath(id) + '/installation' + installationScope(projectId), managedSkillInstallationSchema, write(input, 'PUT')),
    uninstall: (id: string, projectId?: string) =>
      request(packagePath(id) + '/installation' + installationScope(projectId), managedSkillIdResponseSchema, { method: 'DELETE' }),
    installations: (signal?: AbortSignal, projectId?: string) =>
      request(root + '/installations' + installationScope(projectId), managedSkillInstallationsSchema, { signal }),
    catalog: ({ q, category, cursor, projectId }: { q?: string; category?: string; cursor?: string; projectId?: string }, signal?: AbortSignal) => {
      const query = new URLSearchParams({ limit: '24' })
      if (projectId !== undefined) query.set('projectId', projectId)
      if (q) query.set('q', q)
      if (category) query.set('category', category)
      if (cursor) query.set('cursor', cursor)
      return request(root + '/market?' + query, managedSkillCatalogSchema, { signal })
    },
  }
}

export const managedSkillsApi = {
  ...managedPackageApi('/skills'),
  marketCategories: (signal: AbortSignal) =>
    request('/skills/market/categories', skillMarketCategoriesSchema, { signal }),
  publish: (id: string, input: ManagedSkillPublishInput) =>
    request('/skills/' + encodeURIComponent(id) + '/publication', managedSkillPublicationSchema, write(input, 'PUT')),
  projectInstallations: (signal: AbortSignal) =>
    request('/skills/installations?scope=project', projectSkillInstallationsSchema, { signal }),
  systemInstallations: (signal: AbortSignal) =>
    request('/skills/installations?scope=system', systemSkillInstallationsSchema, { signal }),
}
