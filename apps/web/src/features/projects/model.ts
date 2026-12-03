import {
  BookOpen, BriefcaseBusiness, Camera, ChartNoAxesCombined, Code, Compass, Cpu, Database,
  FlaskConical, Folder, Globe, Layers, Lightbulb, Megaphone, Music, Palette, PenTool,
  Rocket, Shield, Sparkles, Target, Terminal, Users, Workflow,
} from 'lucide-react'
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
  rocket: { icon: Rocket, label: '火箭' },
  target: { icon: Target, label: '目标' },
  compass: { icon: Compass, label: '指南针' },
  globe: { icon: Globe, label: '地球' },
  users: { icon: Users, label: '团队' },
  megaphone: { icon: Megaphone, label: '扩音器' },
  palette: { icon: Palette, label: '调色盘' },
  camera: { icon: Camera, label: '相机' },
  'pen-tool': { icon: PenTool, label: '钢笔' },
  music: { icon: Music, label: '音乐' },
  lightbulb: { icon: Lightbulb, label: '灯泡' },
  flask: { icon: FlaskConical, label: '实验瓶' },
  layers: { icon: Layers, label: '图层' },
  database: { icon: Database, label: '数据库' },
  cpu: { icon: Cpu, label: '芯片' },
  terminal: { icon: Terminal, label: '终端' },
  shield: { icon: Shield, label: '盾牌' },
  workflow: { icon: Workflow, label: '工作流' },
} satisfies Record<ProjectIcon, { icon: typeof Folder; label: string }>

export function projectGlyph(value?: string) {
  return value && Object.hasOwn(projectIconOptions, value)
    ? projectIconOptions[value as ProjectIcon].icon
    : Folder
}
