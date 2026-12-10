import { repositorySkillSourcesSchema, marketItemReferenceSchema, marketItemSchema, marketItemsSchema, skillMarketItemsSchema, marketSourcesSchema, repositorySkillInstallationSchema,
  repositorySkillInstallationsSchema, type MarketKind } from '@agent-server/protocol'
import { request } from '../../api/client'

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

const removedItem = marketItemSchema.pick({ id: true }).extend({ id: marketItemReferenceSchema })
function installationPath(itemId: string, projectId?: string, action?: 'refresh' | 'sources') {
  const path = '/market/items/' + encodeURIComponent(itemId) + '/installation' + (action ? '/' + action : '')
  return projectId ? path + '?' + new URLSearchParams({ projectId }) : path
}

export const marketApi = {
  personalInstallations: (signal: AbortSignal) => request('/market/skill-installations', repositorySkillInstallationsSchema, { signal }),
  projectInstallations: (signal: AbortSignal) => request('/market/skill-installations?scope=project', repositorySkillInstallationsSchema, { signal }),
  install: (itemId: string, projectId?: string) => request(installationPath(itemId, projectId), repositorySkillInstallationSchema, { method: 'PUT' }),
  refresh: (itemId: string, projectId?: string) => request(installationPath(itemId, projectId, 'refresh'), repositorySkillInstallationSchema, { method: 'POST' }),
  uninstall: (itemId: string, projectId?: string) => request(installationPath(itemId, projectId), removedItem, { method: 'DELETE' }),
  installedSources: (itemId: string, projectId: string | undefined, signal: AbortSignal) =>
    request(installationPath(itemId, projectId, 'sources'), repositorySkillSourcesSchema, { signal }),
  sources: (kind: MarketKind, signal?: AbortSignal) => request('/market/sources?' + new URLSearchParams({ kind }), marketSourcesSchema, { signal }),
  skillItems: (filters: MarketFilters, signal?: AbortSignal) =>
    request('/market/skills?' + marketParams(filters), skillMarketItemsSchema, { signal }),
  pluginItems: async (filters: MarketFilters, signal?: AbortSignal) => {
    const params = marketParams(filters)
    params.set('kind', 'plugin')
    const page = await request('/market/items?' + params, marketItemsSchema, { signal })
    return { ...page, items: page.items.map(item => ({ sourceType: 'repository' as const, item })) }
  },
}
