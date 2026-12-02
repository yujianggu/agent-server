import { BookOpen, BriefcaseBusiness, ChartNoAxesCombined, Code, Folder, Sparkles } from 'lucide-react'
import type { ProjectIcon } from '@agent-server/protocol'

export const projectIndexUrl = '/projects'
export const pinnedProjectsUrl = '/projects/pinned'

export const projectTabs = [
  ['overview', '基本信息'],
  ['chats', '聊天信息'],
  ['files', '项目资料'],
  ['members', '项目成员'],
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

export const projectIconOptions = {
  folder: { icon: Folder, label: '文件夹' },
  briefcase: { icon: BriefcaseBusiness, label: '公文包' },
  code: { icon: Code, label: '代码' },
  book: { icon: BookOpen, label: '书籍' },
  chart: { icon: ChartNoAxesCombined, label: '图表' },
  sparkles: { icon: Sparkles, label: '星光' },
} satisfies Record<ProjectIcon, { icon: typeof Folder; label: string }>

export function projectGlyph(value?: string) {
  return value && Object.hasOwn(projectIconOptions, value)
    ? projectIconOptions[value as ProjectIcon].icon
    : Folder
}
