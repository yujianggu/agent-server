import type { BusinessSystemDirectory } from '@agent-server/protocol'

const path = '/business-systems'

export type BusinessSystemsRoute = {
  categoryId?: string
  systemId?: string
  query?: string
}

export function isBusinessSystemsRoute(route: string) {
  return /^\/business-systems\/?(?:\?|$)/.test(route)
}

export function businessSystemsUrl({ categoryId, systemId, query }: BusinessSystemsRoute = {}) {
  const params = new URLSearchParams()
  if (categoryId) params.set('category', categoryId)
  if (systemId) params.set('system', systemId)
  if (query) params.set('q', query)
  const search = params.toString()
  return search ? path + '?' + search : path
}

export function readBusinessSystemsRoute(route: string): BusinessSystemsRoute {
  const queryStart = route.indexOf('?')
  const params = new URLSearchParams(queryStart === -1 ? '' : route.slice(queryStart + 1))
  return {
    categoryId: params.get('category') || undefined,
    systemId: params.get('system') || undefined,
    query: params.get('q') || undefined,
  }
}

function normalized(query?: string) {
  return query?.trim().toLowerCase() ?? ''
}

export function quickSystemResults(directory: BusinessSystemDirectory, search: string) {
  const query = normalized(search)
  return directory.categories.flatMap(({ id: categoryId, systems }) => systems
    .filter(({ name }) => name.toLowerCase().includes(query))
    .map(({ name, id }) => ({ id, categoryId, name })))
}

export function businessSystemView(directory: BusinessSystemDirectory, route: BusinessSystemsRoute) {
  const categories = directory.categories.filter(({ systems }) => systems.length > 0)
  const query = normalized(route.query)
  const locatedCategory = route.systemId ? categories.find(({ systems }) => systems.some(({ id }) => id === route.systemId)) : undefined
  const requestedCategory = categories.find(({ id }) => id === route.categoryId)
  const categoryId = (locatedCategory ?? requestedCategory)?.id
  const groups = categories.filter(({ id }) => !categoryId || id === categoryId)
    .map(({ systems, ...category }) => ({
      ...category,
      systems: systems.filter(({ name, productOwnerName, technicalOwnerName }) => !query
        || [name, productOwnerName, technicalOwnerName].some((value) => value?.toLowerCase().includes(query))),
    }))
    .filter(({ systems }) => systems.length > 0)
  const total = groups.reduce((count, group) => count + group.systems.length, 0)
  const targetVisible = locatedCategory && groups[0]?.systems.some(({ id }) => id === route.systemId)
  return {
    categories, categoryId, total, groups,
    selectedSystemId: targetVisible ? route.systemId : undefined,
    unavailableSystem: !!route.systemId && !locatedCategory,
  }
}
