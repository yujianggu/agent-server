import type { Expert, ExpertFolder } from '@agent-server/protocol'

export const expertMarketUrl = '/experts?view=market'

export function expertMarketDetailUrl(id: string, tab: ExpertTab = 'overview') {
  const params = new URLSearchParams({ view: 'market' })
  if (tab !== 'overview') params.set('tab', tab)
  return `/experts/${encodeURIComponent(id)}?${params}`
}

export const expertSourceLabels = {
  builtin: '内置',
  owner: '我创建的',
  shared: '分享给我的',
  market: '市场安装',
} satisfies Record<NonNullable<Expert['source']>, string>

export const defaultExpertFolder = {
  id: 'default', name: '默认分类', icon: 'folder', description: '', canManage: false,
} as const satisfies ExpertFolder

export const expertTabs = [
  ['overview', '基本信息'],
  ['bindings', '技能与插件'],
] as const

export type ExpertTab = typeof expertTabs[number][0]

export function expertFolderName({ id, name }: Pick<ExpertFolder, 'id' | 'name'>) {
  return id !== defaultExpertFolder.id && name === defaultExpertFolder.name ? `${name}（业务分类）` : name
}

export function isExpertRoute(route: string) {
  return /^\/experts(?:[/?]|$)/.test(route)
}

export function readExpertRoute(route: string) {
  const [path, search] = route.split('?')
  const params = new URLSearchParams(search)
  const id = /^\/experts\/([^/]+)\/?$/.exec(path ?? '')?.[1]
  const market = params.get('view') === 'market'
  const pinned = params.get('view') === 'pinned'
  const tab = expertTabs.find(([value]) => value === params.get('tab'))?.[0] ?? 'overview'
  return {
    id,
    folderId: pinned || market ? null : params.get('folder'),
    pinned,
    market,
    tab,
  }
}

export function expertUrl(id?: string, folderId?: string | null, pinned = false, tab: ExpertTab = 'overview') {
  const path = id === undefined ? '/experts' : `/experts/${encodeURIComponent(id)}`
  const params = new URLSearchParams()
  if (pinned) params.set('view', 'pinned')
  else if (folderId !== undefined) params.set('folder', folderId ?? defaultExpertFolder.id)
  if (id !== undefined && tab !== 'overview') params.set('tab', tab)
  const query = params.toString()
  return query ? `${path}?${query}` : path
}
