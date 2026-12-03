export function isExpertRoute(route: string) {
  return /^\/experts(?:[/?]|$)/.test(route)
}

export function readExpertRoute(route: string) {
  const [path, search] = route.split('?')
  const params = new URLSearchParams(search)
  const pinned = params.get('view') === 'pinned'
  return {
    id: /^\/experts\/([^/]+)\/?$/.exec(path ?? '')?.[1],
    folderId: pinned ? null : params.get('folder'),
    pinned,
  }
}

export function expertUrl(id?: string, folderId: string | null = null, pinned = false) {
  const path = id === undefined ? '/experts' : `/experts/${encodeURIComponent(id)}`
  if (pinned) return path + '?view=pinned'
  return folderId ? `${path}?${new URLSearchParams({ folder: folderId })}` : path
}
