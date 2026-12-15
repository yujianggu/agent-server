import { repositorySkillSourcesSchema, marketItemIdResponseSchema, skillMarketItemsSchema, marketSourcesSchema, repositorySkillInstallationSchema,
  repositorySkillInstallationsSchema, type MarketKind } from '@agent-server/protocol'
import { apiRoot, readError, request, sessionHeaders, watchAuthentication, write } from '../../api/client'

interface MarketFilters {
  sourceCode?: string
  category?: string
  q?: string
  cursor?: string
}

function marketParams(filters: MarketFilters) {
  const params = new URLSearchParams({ limit: '24' })
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value)
  }
  return params
}

function installationPath(itemId: string, projectId?: string, action?: 'refresh' | 'sources' | 'download') {
  const path = '/market/items/' + encodeURIComponent(itemId) + '/installation' + (action ? '/' + action : '')
  return projectId ? path + '?' + new URLSearchParams({ projectId }) : path
}

function versionPath(itemId: string, action: 'sources' | 'download', version: number) {
  return '/market/items/' + encodeURIComponent(itemId) + '/' + action + '?' + new URLSearchParams({ version: String(version) })
}

export const marketApi = {
  marketSources: (itemId: string, version: number, signal: AbortSignal) =>
    request(versionPath(itemId, 'sources', version), repositorySkillSourcesSchema, { signal, cache: 'no-store' }),
  async download(itemId: string, version: number, signal: AbortSignal, installed?: { projectId?: string; commit: string }) {
    const check = watchAuthentication(signal)
    const path = installed
      ? installationPath(itemId, undefined, 'download') + '?' + new URLSearchParams(installed.projectId
          ? { projectId: installed.projectId, commit: installed.commit } : { commit: installed.commit })
      : versionPath(itemId, 'download', version)
    const response = await fetch(apiRoot + path, {
      credentials: 'same-origin', headers: sessionHeaders(), signal, cache: 'no-store',
    })
    if (!response.ok) {
      const failure = await readError(response)
      check(failure)
      throw failure
    }
    return response.blob()
  },
  personalInstallations: (signal: AbortSignal, kind: MarketKind = 'skill') => request('/market/' + kind + '-installations', repositorySkillInstallationsSchema, { signal }),
  projectInstallations: (signal: AbortSignal, kind: MarketKind = 'skill') => request('/market/' + kind + '-installations?scope=project', repositorySkillInstallationsSchema, { signal }),
  install: (itemId: string, expectedVersion: number, projectId?: string, replacementToken?: string) =>
    request(installationPath(itemId, projectId), repositorySkillInstallationSchema,
      write({ expectedVersion, replacementToken }, 'PUT')),
  refresh: (itemId: string, expectedVersion: number, projectId?: string, replacementToken?: string) =>
    request(installationPath(itemId, projectId, 'refresh'), repositorySkillInstallationSchema,
      write({ expectedVersion, replacementToken })),
  uninstall: (itemId: string, projectId?: string, expectedCommit?: string) =>
    request(installationPath(itemId, projectId), marketItemIdResponseSchema,
      expectedCommit ? write({ expectedCommit }, 'DELETE') : { method: 'DELETE' }),
  installedSources: (itemId: string, projectId: string | undefined, signal: AbortSignal) =>
    request(installationPath(itemId, projectId, 'sources'), repositorySkillSourcesSchema, { signal }),
  sources: (kind: MarketKind, signal?: AbortSignal) => request('/market/sources?' + new URLSearchParams({ kind }), marketSourcesSchema, { signal }),
  skillItems: (filters: MarketFilters, signal?: AbortSignal) =>
    request('/market/skills?' + marketParams(filters), skillMarketItemsSchema, { signal }),
  pluginItems: (filters: MarketFilters, signal?: AbortSignal) =>
    request('/market/plugins?' + marketParams(filters), skillMarketItemsSchema, { signal }),
}
