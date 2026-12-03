import type { BusinessSystemDirectory } from '@agent-server/protocol'

const path = '/business-systems'
const previewSize = 2
const pageSize = 6

export type BusinessSystemsRoute = {
  categoryId?: string
  systemId?: string
  query?: string
  page?: number
}

export function isBusinessSystemsRoute(route: string) {
  return /^\/business-systems\/?(?:\?|$)/.test(route)
}

export function businessSystemsUrl({ categoryId, systemId, query, page }: BusinessSystemsRoute = {}) {
  const params = new URLSearchParams()
  if (categoryId) params.set('category', categoryId)
  if (systemId) params.set('system', systemId)
  if (query) params.set('q', query)
  if (page && page > 1) params.set('page', String(page))
  const search = params.toString()
  return search ? path + '?' + search : path
}

export function readBusinessSystemsRoute(route: string): BusinessSystemsRoute {
  const queryStart = route.indexOf('?')
  const params = new URLSearchParams(queryStart === -1 ? '' : route.slice(queryStart + 1))
  const page = Number(params.get('page'))
  return {
    categoryId: params.get('category') || undefined,
    systemId: params.get('system') || undefined,
    query: params.get('q') || undefined,
    page: Number.isSafeInteger(page) && page > 0 ? page : undefined,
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
  const overview = !categoryId && !query
  const matches = categories.filter(({ id }) => !categoryId || id === categoryId)
    .map(({ systems, ...category }) => ({
      ...category,
      systems: systems.filter(({ name, productOwnerName, technicalOwnerName }) => !query
        || [name, productOwnerName, technicalOwnerName].some((value) => value?.toLowerCase().includes(query))),
    }))
    .filter(({ systems }) => systems.length > 0)
  const total = matches.reduce((count, group) => count + group.systems.length, 0)
  const categorySystems = categoryId ? matches[0]?.systems : undefined
  const position = categorySystems?.findIndex(({ id }) => id === route.systemId) ?? -1
  const pages = categoryId ? Math.max(1, Math.ceil(total / pageSize)) : 1
  const page = position >= 0 ? Math.floor(position / pageSize) + 1 : Math.min(pages, route.page ?? 1)
  const offset = (page - 1) * pageSize
  const groups = matches.map(({ systems, ...category }) => ({
    ...category,
    total: systems.length,
    systems: categoryId ? systems.slice(offset, offset + pageSize) : overview ? systems.slice(0, previewSize) : systems,
  }))
  return {
    categories, categoryId, overview, total, groups, page, pages,
    selectedSystemId: position >= 0 ? route.systemId : undefined,
    unavailableSystem: !!route.systemId && !locatedCategory,
  }
}
