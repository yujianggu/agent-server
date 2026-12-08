export function myPluginsUrl(pluginId?: string) {
  const params = new URLSearchParams({ view: 'my-plugins' })
  if (pluginId) params.set('plugin', pluginId)
  return '/plugins?' + params.toString()
}

export function myPluginsRoute(route: string) {
  const [path, query] = route.split('?')
  if (path !== '/plugins' && path !== '/plugins/') return undefined
  const params = new URLSearchParams(query)
  return params.get('view') === 'my-plugins' ? { pluginId: params.get('plugin') ?? undefined } : undefined
}
