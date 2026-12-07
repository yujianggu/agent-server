import { directoryIcons, type DirectoryIcon } from '@agent-server/protocol'

export const skillTabs = ['个人', 'factory-pqcp', '系统', '推荐'] as const
export type SkillScope = typeof skillTabs[number]
export interface Skill {
  id: string
  name: string
  summary: string
  scope: SkillScope
  icon?: DirectoryIcon
  instructions?: string
  sourceVersion?: string
}
export interface SkillDirectory {
  installed: string[]
  custom: Skill[]
}

export const skillCatalog: Skill[] = [
  { id: 'budget-data-refresh', name: '预算数据重新拉取', scope: 'factory-pqcp',
    summary: '从源系统重新读取项目预算，保存新快照并生成指定月份的预算汇总。' },
  { id: 'budget-execution-report', name: '预算执行汇总', scope: 'factory-pqcp',
    summary: '默认重新拉取预算并生成HTML汇总，可明确指定使用已有快照。' },
  { id: 'agent-introspection-debugging', name: 'Agent Introspection Debugging', scope: '个人',
    summary: 'Structured self-debugging for AI agent failures' },
  { id: 'agent-self-evaluation', name: 'Agent Self Evaluation', scope: '个人',
    summary: 'Use after completing any non-trivial task. The agent evaluates the accuracy, completeness, and clarity of its work.' },
  { id: 'agent-sort', name: 'Agent Sort', scope: '个人', summary: 'Evidence-backed ECC install planning' },
  { id: 'ai-regression-testing', name: 'AI Regression Testing', scope: '个人',
    summary: 'Regression testing strategies for AI-assisted development' },
  { id: 'api-design', name: 'API Design', scope: '个人',
    summary: 'REST API design patterns for resources, pagination, and error handling' },
  { id: 'architecture-decision-records', name: 'Architecture Decision Records', scope: '个人',
    summary: 'Capture architectural decisions with their context and rationale' },
  { id: 'backend-patterns', name: 'Backend Patterns', scope: 'factory-pqcp',
    summary: 'Backend architecture, caching, and database optimization' },
  { id: 'coding-standards', name: 'Coding Standards', scope: 'factory-pqcp',
    summary: 'Cross-project conventions for naming and readability' },
  { id: 'skill-creator', name: 'Skill Creator', scope: '系统',
    summary: 'Create or update reusable Codex skills' },
  { id: 'skill-installer', name: 'Skill Installer', scope: '系统',
    summary: 'Install Codex skills from a catalog or a repository' },
  { id: 'playwright', name: 'Playwright', scope: '推荐', summary: 'Automate real browsers from the terminal' },
]

export function searchSkills(skills: readonly Skill[], query: string): Skill[] {
  const term = query.trim().toLowerCase()
  return skills.filter(skill => [skill.name, skill.summary, skill.id].some(field => field.toLowerCase().includes(term)))
}

function validText(text: unknown, limit: number): text is string {
  return typeof text === 'string' && text.trim().length > 0 && text.trim().length <= limit
}

export const skillInstructionLimit = 24_000

export function createCustomSkill(name: string, summary: string, instructions = '', {
  id = 'custom-' + crypto.randomUUID(), icon,
}: { id?: string; icon?: DirectoryIcon } = {}): Skill {
  if (!validText(name, 80) || !validText(summary, 500)) {
    throw new Error('请填写技能名称（最多 80 字）和说明（最多 500 字）。')
  }
  const content = instructions.trim()
  if (content.length > skillInstructionLimit) throw new Error('技能指令最多 24,000 字。')
  return { id, name: name.trim(), summary: summary.trim(), scope: '个人', ...(icon && { icon }),
    ...(content && { instructions: content }) }
}

function readCustomSkills(entries: unknown[]): Skill[] {
  const custom = new Map<string, Skill>()
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || !('id' in entry) || typeof entry.id !== 'string'
      || !/^custom-[a-f0-9-]{36}$/.test(entry.id) || !('name' in entry) || !validText(entry.name, 80)
      || !('summary' in entry) || !validText(entry.summary, 500)) continue
    const instructions = 'instructions' in entry && validText(entry.instructions, skillInstructionLimit)
      ? entry.instructions : ''
    const storedIcon = 'icon' in entry ? entry.icon : undefined
    const icon = directoryIcons.find(option => option === storedIcon)
    const version = 'sourceVersion' in entry && typeof entry.sourceVersion === 'string' && /^[0-9a-f-]{36}$/.test(entry.sourceVersion)
      ? entry.sourceVersion : undefined
    const skill = createCustomSkill(entry.name, entry.summary, instructions, { id: entry.id, icon })
    custom.set(entry.id, version ? { ...skill, sourceVersion: version } : skill)
  }
  return [...custom.values()]
}

export function skillStorageKey(workspaceKey: string): string {
  return 'skill-directory.v1.' + workspaceKey
}

export function readSkillDirectory(workspaceKey: string): SkillDirectory {
  const raw = localStorage.getItem(skillStorageKey(workspaceKey))
  if (raw === null) return { installed: [], custom: [] }
  const value: unknown = JSON.parse(raw)
  if (!value || typeof value !== 'object' || !('installed' in value) || !Array.isArray(value.installed)
    || !('custom' in value) || !Array.isArray(value.custom)) throw new Error('无法读取已保存的技能记录。')
  const custom = readCustomSkills(value.custom)
  const known = new Set([...skillCatalog, ...custom].map(skill => skill.id))
  const installed = value.installed.filter((id: unknown): id is string => typeof id === 'string' && known.has(id))
  return { custom, installed: [...new Set(installed)] }
}

export function writeSkillDirectory(workspaceKey: string, directory: SkillDirectory): void {
  localStorage.setItem(skillStorageKey(workspaceKey), JSON.stringify(directory))
}
