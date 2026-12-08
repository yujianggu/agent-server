export function chatUrl(projectId?: string) {
  return projectId ? '/chat?' + new URLSearchParams({ project: projectId }) : '/chat'
}

export function isChatRoute(route: string) {
  const [path, query] = route.split('?', 2)
  if (path === '/') return !!new URLSearchParams(query).get('project')
  return /^\/(?:chat|c\/[^/]+)\/?$/.test(path ?? '')
}

export function isWorkspaceHome(route: string) {
  return route.split('?')[0] === '/' && !isChatRoute(route)
}
