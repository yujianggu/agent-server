import {
  BookOpen, BriefcaseBusiness, Camera, ChartNoAxesCombined, Code, Compass, Cpu, Database,
  FlaskConical, Folder, Globe, GraduationCap, Layers, Lightbulb, Megaphone, Music, Palette, PenTool,
  Rocket, Shield, Sparkles, Target, Terminal, Users, Workflow,
} from 'lucide-react'
import { defaultExpertIcon, type DirectoryIcon, type ExpertIcon } from '@agent-server/protocol'

export const directoryIconOptions = {
  'graduation-cap': { icon: GraduationCap, label: '学士帽' },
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
} satisfies Record<ExpertIcon, { icon: typeof Folder; label: string }>

export function directoryGlyph(value?: string) {
  return value && value !== defaultExpertIcon && Object.hasOwn(directoryIconOptions, value)
    ? directoryIconOptions[value as DirectoryIcon].icon
    : Folder
}

export function expertGlyph(value: ExpertIcon) {
  return directoryIconOptions[value].icon
}
