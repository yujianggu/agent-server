import { z } from 'zod'
import { managedSkillIdSchema } from './managed-skills.js'

const manifestPath = '.codex-plugin/plugin.json'
const maxSkills = 16
const manifestSchema = z.looseObject({
  name: managedSkillIdSchema,
  version: z.string().max(64).regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/),
  description: z.string().max(4096).optional(),
  author: z.object({ name: z.string().max(256).optional() }).optional(),
  homepage: z.string().optional(), repository: z.string().optional(), license: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  interface: z.object({
    displayName: z.string().max(256).optional(), shortDescription: z.string().max(4096).optional(),
    logo: z.string().optional(), logoDark: z.string().optional(), composerIcon: z.string().optional(),
    screenshots: z.array(z.string()).optional(),
  }).optional(),
  skills: z.string().optional(), apps: z.string().optional(), mcpServers: z.string().optional(), hooks: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
})

type Manifest = z.infer<typeof manifestSchema>
type Component = { label: string; path: string }
type Skill = { id: string; path: string }

export type PluginStructure = {
  name: string
  version: string
  displayName: string
  description: string
  authorName: string
  skills: Skill[]
  components: Component[]
  /** Invalid packages cannot be imported. */
  errors: string[]
  /** Unsupported packages can be previewed, but cannot be activated. */
  reasons: string[]
  /** A structural check only. The server must still validate file modes, sizes, text and references. */
  executable: boolean
}

function validPath(path: string, allowPlaceholder = false) {
  const parts = path.split('/')
  return path.length <= 192 && parts.length <= 10 && !/[\\:\p{Cc}\p{Cf}\p{Cs}]/u.test(path)
    && parts.every((part, i) => (allowPlaceholder && part === '.gitkeep' && i === parts.length - 1)
      || (part && part.trim() === part && !/^(?:\.{1,2}|(?:\.git|git~1)\.*|\.gitkeep)$/i.test(part)))
}

// Apply the same case and unicode collision checks to implicit parents as to explicit entries.
export function pluginPathErrors(files: readonly string[], directories: readonly string[] = []) {
  const seen = new Map<string, string>()
  const filePaths = new Set(files)
  const errors = new Set<string>()
  if (filePaths.size !== files.length || new Set(directories).size !== directories.length) errors.add('插件包中存在重复路径。')
  for (const path of [...files, ...directories]) {
    // Upstream repositories may include a literal marker. It cannot serve as a directory or manifest reference.
    if (!validPath(path, filePaths.has(path))) {
      errors.add(`无效的插件路径「${path}」。`)
      continue
    }
    const parts = path.split('/')
    for (let i = 1; i <= parts.length; i++) {
      const name = parts.slice(0, i).join('/')
      const key = name.normalize('NFC').toLowerCase()
      if ((seen.has(key) && seen.get(key) !== name) || (i < parts.length && filePaths.has(name))) {
        errors.add(`插件内路径冲突「${name}」。`)
      }
      seen.set(key, name)
    }
  }
  for (const dir of directories) if (filePaths.has(dir)) errors.add(`文件与目录同名「${dir}」。`)
  return [...errors]
}

function parseManifest(text: string, errors: string[]) {
  try {
    const result = manifestSchema.safeParse(JSON.parse(text))
    if (result.success) return result.data
    const fields = result.error.issues.map(issue => issue.path.join('.')).join('、')
    errors.push(`${manifestPath} 中的 ${fields} 缺失或格式错误。`)
  } catch {
    errors.push(`${manifestPath} 需要有效的 JSON。`)
  }
}

function relativePath(value: string, errors: string[], directory = false) {
  const relative = value.replace(/^\.\//, '')
  const path = directory ? relative.replace(/\/$/, '') : relative
  if (validPath(path)) return path
  errors.push(`清单引用必须是包内相对路径「${value}」。`)
  return ''
}

const implicit = new Map([
  ['.app.json', '应用'], ['.mcp.json', 'MCP'], ['hooks.json', '钩子'], ['hooks', '钩子'],
  ['scripts', '脚本'], ['commands', '命令'], ['ui', '界面'], ['agents', '代理'], ['mcp', 'MCP 服务'],
])
const declared = [['apps', '应用'], ['mcpServers', 'MCP'], ['hooks', '钩子']] as const

function inspectComponents(files: Set<string>, manifest: Manifest | undefined, errors: string[]) {
  const components = new Map<string, string>()
  function requireFile(value: string) {
    const path = relativePath(value, errors)
    if (path && !files.has(path)) errors.push(`清单引用的文件「${path}」不存在。`)
    return path
  }
  for (const [field, label] of declared) {
    const value = manifest?.[field]
    if (typeof value === 'string') components.set(requireFile(value), label)
    else if (value !== undefined) components.set(manifestPath, label)
  }
  const ui = manifest?.interface
  for (const ref of [ui?.logo, ui?.logoDark, ui?.composerIcon, ...(ui?.screenshots ?? [])]) {
    if (ref !== undefined) requireFile(ref)
  }
  for (const path of files) {
    const parts = path.split('/')
    const offset = parts[0] === 'skills' ? 2 : 0
    if (parts.slice(offset).join('/') === 'agents/openai.yaml') continue
    const label = implicit.get(parts[offset]?.toLowerCase() ?? '')
    if (label) components.set(parts.slice(0, offset + 1).join('/'), label)
  }
  return Array.from(components, ([path, label]) => ({ label, path }))
}

const documentationFile = /^(?:readme|license|notice)(?:\.(?:md|txt))?$/i
const asset = /^[^.][^/]*\.(?:md|txt|json|yaml|yml|csv|png|jpg|jpeg|gif|webp|svg)$/i

function isPassiveFile(path: string) {
  if (path === manifestPath || path === 'agents/openai.yaml' || documentationFile.test(path)) return true
  const parts = path.split('/')
  if (!['skills', 'assets', 'references'].includes(parts[0]!)) return false
  if (parts.some(part => !part || part.startsWith('.'))) return false
  if (parts.slice(parts[0] === 'skills' ? 2 : 1).some(part => /^(?:scripts|hooks|commands|ui|mcp)$/i.test(part))) return false
  const file = parts.at(-1)!
  return documentationFile.test(file) || asset.test(file)
}

function inspectSkills(files: Set<string>, manifest: Manifest | undefined, errors: string[], reasons: string[]) {
  const root = relativePath(manifest?.skills ?? 'skills', errors, true)
  const prefix = root + '/'
  const paths = [...files].filter(path => path.startsWith(prefix)).sort()
  const skills = paths.filter(path => path.endsWith('/SKILL.md')).map(path => ({ path, id: path.split('/').at(-2)! }))
  if (!skills.length) reasons.push('此插件不包含可加载的技能。')
  if (skills.length > maxSkills) reasons.push(`共 ${skills.length} 个技能，当前最多可执行 ${maxSkills} 个。`)
  if (root !== 'skills' || (paths.length && !manifest?.skills)) reasons.push('当前仅支持显式声明 skills/ 目录的插件。')
  const seen = new Set<string>()
  for (const { id, path } of skills) {
    if (path !== prefix + id + '/SKILL.md') reasons.push(`暂不支持嵌套技能「${path}」。`)
    if (!managedSkillIdSchema.safeParse(id).success) reasons.push(`技能目录名称无效「${id}」。`)
    if (seen.has(id)) reasons.push(`技能目录名称重复「${id}」。`)
    seen.add(id)
  }
  const roots = new Set(paths.flatMap(path => {
    const child = path.slice(prefix.length)
    if (!child.includes('/') && documentationFile.test(child)) return []
    return [prefix + child.split('/')[0]!]
  }))
  for (const dir of roots) {
    if (!files.has(dir + '/SKILL.md')) reasons.push(`「${dir}」缺少 SKILL.md。`)
  }
  return skills
}

/** File paths are relative to one plugin root. No component is fetched or evaluated. */
export function inspectPluginStructure(paths: readonly string[], manifestText: string): PluginStructure {
  const errors = pluginPathErrors(paths)
  const reasons: string[] = []
  const files = new Set(paths)
  if (!files.has(manifestPath)) errors.push(`缺少插件清单 ${manifestPath}。`)
  const manifest = parseManifest(manifestText, errors)
  const components = inspectComponents(files, manifest, errors)
  const skills = inspectSkills(files, manifest, errors, reasons)
  const unknown = Object.keys(manifest ?? {}).filter(key => !Object.hasOwn(manifestSchema.shape, key))
  if (unknown.length) reasons.push(`暂不支持清单字段 ${unknown.join('、')}。`)
  if (components.length) reasons.push(`暂不支持运行${[...new Set(components.map(item => item.label))].join('、')}组件。`)
  const other = paths.find(path => !isPassiveFile(path) && !components.some(item => path === item.path || path.startsWith(item.path + '/')))
  if (other) reasons.push(`「${other}」只支持预览。`)
  const name = manifest?.name ?? ''
  return {
    name, version: manifest?.version ?? '', displayName: manifest?.interface?.displayName || name,
    description: manifest?.description || manifest?.interface?.shortDescription || '', authorName: manifest?.author?.name ?? '',
    skills, components, errors, reasons, executable: !errors.length && !reasons.length,
  }
}
