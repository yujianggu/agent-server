export { directoryGlyph as projectGlyph } from '../../app/directory-icons'

export function projectLabel(name: string, kind: 'personal' | 'project') {
  return kind === 'project' && name === '个人聊天' ? '项目 · ' + name : name
}

export const projectIndexUrl = '/projects'
export const pinnedProjectsUrl = '/projects/pinned'

export const projectTabs = [
  ['overview', '基本信息'],
  ['chats', '聊天信息'],
  ['files', '项目资料'],
  ['skills', '已装技能'],
  ['plugins', '已装插件'],
  ['experts', '已装专家'],
] as const

export type ProjectTab = typeof projectTabs[number][0]

export type ProjectPinActions = {
  pending: ReadonlySet<string>
  status: (id: string) => boolean | undefined
  change: (id: string, pinned: boolean) => void
}

export function isProjectRoute(route: string) {
  return /^\/projects(?:[/?]|$)/.test(route)
}

export function projectRoute(route: string) {
  const [path, search] = route.split('?')
  const params = new URLSearchParams(search)
  const id = /^\/projects\/([^/]+)\/?$/.exec(path ?? '')?.[1]
  const pinned = id === 'pinned'
  const tab = projectTabs.find(([value]) => value === params.get('tab'))?.[0] ?? 'overview'
  return {
    id: pinned ? undefined : id,
    tab,
    pinned,
  }
}

export function projectUrl(id?: string, tab: ProjectTab = 'overview') {
  if (!id) return projectIndexUrl
  const path = `${projectIndexUrl}/${encodeURIComponent(id)}`
  return tab === 'overview' ? path : `${path}?tab=${tab}`
}
