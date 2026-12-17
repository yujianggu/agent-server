import {
  effectiveSkillInstallationsSchema, managedSkillCatalogSchema, managedSkillDetailSchema, managedSkillIdResponseSchema, managedSkillInstallationSchema, managedSkillWorkIdSchema,
  managedSkillInstallationsSchema, managedSkillListSchema, managedSkillPublicationSchema, managedSkillSchema,
  managedSkillSourcesSchema, managedSkillVersionSchema, projectSkillInstallationsSchema, publicationOperationSchema, skillMarketCategoriesSchema, systemSkillInstallationsSchema,
  type ManagedSkillApprovalInput, type ManagedSkillCreateInput, type ManagedSkillInstallInput, type ManagedSkillInstallation,
  type ManagedSkillUninstallInput,
  type ManagedSkillPublishInput, type ManagedSkillSaveSourcesInput, type ManagedSkillSourcesView, type ManagedSkillUpdateInput,
} from '@agent-server/protocol'
import { ApiError, apiRoot, readError, request, sessionHeaders, watchAuthentication, write } from '../../api/client'

function authorRequest(root: '/skills' | '/plugins', workId: string | undefined, init: RequestInit): RequestInit {
  if (!workId || !managedSkillWorkIdSchema.safeParse(workId).success) {
    const plugin = root === '/plugins'
    throw new ApiError(409, plugin ? 'PLUGIN_ID_REQUIRED' : 'SKILL_ID_REQUIRED', `无法确认${plugin ? '插件' : '技能'}身份，请刷新页面后重试。`)
  }
  const headers = new Headers(init.headers)
  headers.set(root === '/plugins' ? 'X-Plugin-Id' : 'X-Skill-Id', workId)
  return { ...init, headers }
}

function installationScope(projectId?: string) {
  return projectId === undefined ? '' : '?' + new URLSearchParams({ projectId })
}

export function managedPackageApi(root: '/skills' | '/plugins') {
  const packagePath = (id: string) => root + '/' + encodeURIComponent(id)
  const authorWrite = (workId: string | undefined, init: RequestInit) => authorRequest(root, workId, init)
  return {
    mine: (signal?: AbortSignal) => request(root + '/mine', managedSkillListSchema, { signal }),
    create: (input: ManagedSkillCreateInput) => request(root, managedSkillSchema, write(input)),
    detail: (id: string, signal?: AbortSignal, projectId?: string) =>
      request(packagePath(id) + '/detail' + installationScope(projectId), managedSkillDetailSchema, { signal }),
    update: (id: string, input: ManagedSkillUpdateInput, workId?: string) =>
      request(packagePath(id), managedSkillSchema, authorWrite(workId, write(input, 'PATCH'))),
    remove: (id: string, workId?: string) => request(packagePath(id), managedSkillIdResponseSchema, authorWrite(workId, { method: 'DELETE' })),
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
    saveSources: (id: string, input: ManagedSkillSaveSourcesInput, workId?: string) =>
      request(packagePath(id) + '/sources', managedSkillSourcesSchema, authorWrite(workId, write(input, 'PUT'))),
    makeVersion: (id: string, input: ManagedSkillApprovalInput, workId?: string) =>
      request(packagePath(id) + '/versions', managedSkillVersionSchema, authorWrite(workId, write(input))),
    unlist: (id: string, workId?: string) =>
      request(packagePath(id) + '/publication', managedSkillIdResponseSchema, authorWrite(workId, { method: 'DELETE' })),
    install: (id: string, input: ManagedSkillInstallInput, projectId?: string, workId?: string) => {
      const init = write(input, 'PUT')
      return request(packagePath(id) + '/installation' + installationScope(projectId), managedSkillInstallationSchema,
        input.source === 'mine' ? authorWrite(workId, init) : init)
    },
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
    archived: (signal?: AbortSignal) => request(root + '/mine?archived=true', managedSkillListSchema, { signal }),
    archive: (id: string, workId?: string) => request(packagePath(id) + '/archive',
      managedSkillIdResponseSchema, authorWrite(workId, { method: 'POST' })),
    restore: (id: string, workId?: string) => request(packagePath(id) + '/restore',
      managedSkillIdResponseSchema, authorWrite(workId, { method: 'POST' })),
    uninstall: (id: string, { source, commit }: ManagedSkillInstallation, projectId?: string) =>
      request(packagePath(id) + '/installation' + installationScope(projectId), managedSkillIdResponseSchema,
        write({ expectedSource: source, expectedCommit: commit } satisfies ManagedSkillUninstallInput, 'DELETE')),
    marketCategories: (signal: AbortSignal) =>
      request(root + '/market/categories', skillMarketCategoriesSchema, { signal }),
    publicationOperation: (id: string, workId?: string, signal?: AbortSignal) =>
      request(packagePath(id) + '/publication-operation', publicationOperationSchema.nullable(), authorWrite(workId, { signal })),
    startPublication: (id: string, input: ManagedSkillPublishInput, workId?: string) =>
      request(packagePath(id) + '/publication-operation', publicationOperationSchema, authorWrite(workId, write(input, 'PUT'))),
    cancelPublication: (id: string, requestId: string, workId?: string) =>
      request(packagePath(id) + '/publication-operation', publicationOperationSchema.nullable(),
        authorWrite(workId, write({ requestId }, 'DELETE'))),
    publish: (id: string, input: ManagedSkillPublishInput, workId?: string) =>
      request(packagePath(id) + '/publication', managedSkillPublicationSchema, authorWrite(workId, write(input, 'PUT'))),
    effectiveInstallations: (projectId: string, signal: AbortSignal) =>
      request(root + '/installations?' + new URLSearchParams({ scope: 'effective', projectId }), effectiveSkillInstallationsSchema, { signal }),
    projectInstallations: (signal: AbortSignal) =>
      request(root + '/installations?scope=project', projectSkillInstallationsSchema, { signal }),
    systemInstallations: (signal: AbortSignal) =>
      request(root + '/installations?scope=system', systemSkillInstallationsSchema, { signal }),
  }
}

export const managedSkillsApi = managedPackageApi('/skills')
