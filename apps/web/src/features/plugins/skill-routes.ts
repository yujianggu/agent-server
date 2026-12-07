export function mySkillsUrl(skillId?: string) {
  const params = new URLSearchParams({ view: 'my-skills' })
  if (skillId) params.set('skill', skillId)
  return '/plugins?' + params.toString()
}

export function mySkillsRoute(route: string) {
  const [path, query] = route.split('?')
  if (path !== '/plugins' && path !== '/plugins/') return undefined
  const params = new URLSearchParams(query)
  return params.get('view') === 'my-skills' ? { skillId: params.get('skill') ?? undefined } : undefined
}
