import { Brain, ClipboardList, History, Images, Layers, ScanLine, Sparkles, type LucideIcon } from 'lucide-react'

interface LaboratoryPage {
  path: string
  title: string
  icon: LucideIcon
}

interface LaboratorySection {
  title: string
  icon: LucideIcon
  pages: readonly [LaboratoryPage, ...LaboratoryPage[]]
}

export const laboratorySections: readonly LaboratorySection[] = [
  { title: 'Auto Skill', icon: Sparkles, pages: [
    { path: '/auto-skill', title: '质量工单', icon: ClipboardList },
  ] },
  { title: '视觉处理', icon: ScanLine, pages: [
    { path: '/vision-processing', title: '媒体库', icon: Images },
  ] },
  { title: '意图识别', icon: Brain, pages: [
    { path: '/intent-recognition', title: 'Laya模型', icon: Layers },
    { path: '/intent-recognition/trigger-history', title: '触发记录', icon: History },
  ] },
]

export interface LaboratoryRoute {
  section: LaboratorySection
  page: LaboratoryPage
}

export function laboratoryRoute(route: string): LaboratoryRoute | undefined {
  const path = route.split('?')[0]?.replace(/\/$/, '')
  for (const section of laboratorySections) {
    const page = section.pages.find(item => item.path === path)
    if (page) return { section, page }
  }
}
