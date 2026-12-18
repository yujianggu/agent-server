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
  /** Installation blockers for packages that can still be previewed. */
  reasons: string[]
  /** Structural installation eligibility only. Does not authorize running bundled code. */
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
const componentLabels = { apps: '应用', mcpServers: 'MCP', hooks: '钩子' } as const
type ConfigField = keyof typeof componentLabels
type ConfigTexts = Readonly<Record<string, string | undefined>>
const standardConfigs = new Map<string, ConfigField>([
  ['.app.json', 'apps'], ['.mcp.json', 'mcpServers'], ['hooks.json', 'hooks'], ['hooks/hooks.json', 'hooks'],
])

function configFiles(manifest: Manifest | undefined, errors: string[], reasons: string[], files?: Set<string>) {
  const configs = new Map(standardConfigs)
  for (const field of Object.keys(componentLabels) as ConfigField[]) {
    const value = manifest?.[field]
    if (typeof value !== 'string') continue
    const path = relativePath(value, errors)
    if (!path) continue
    if (files && !files.has(path)) errors.push(`清单引用的文件「${path}」不存在。`)
    if (configs.has(path) && configs.get(path) !== field) reasons.push(`清单的 ${field} 不能引用 ${path}。`)
    else configs.set(path, field)
  }
  return configs
}

/** Only these package-local files need decoding for the structural check. */
export function pluginConfigPaths(manifestText: string) {
  return [...configFiles(parseManifest(manifestText, []), [], []).keys()]
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function configState(field: ConfigField, text: string) {
  let config: unknown
  try { config = JSON.parse(text) } catch { return 'invalid' }
  if (!isObject(config)) return 'invalid'
  // Only a single empty wrapper or {} represents an empty connector.
  const empty = /^\s*\{\s*(?:"(apps|mcpServers|hooks)"\s*:\s*\{\s*\}\s*)?\}\s*$/.exec(text)
  if (empty && (!empty[1] || empty[1] === field)) return 'empty'
  const entries = field === 'hooks' && !Object.hasOwn(config, field) ? config : config[field]
  if (!isObject(entries) || !Object.keys(entries).length) return 'invalid'
  return field === 'hooks' || Object.values(entries).every(isObject) ? 'configured' : 'invalid'
}

function inspectComponents(files: Set<string>, manifest: Manifest | undefined, errors: string[], reasons: string[],
  texts: ConfigTexts) {
  const components = new Map<string, string>()
  const configs = configFiles(manifest, errors, reasons, files)
  for (const [path, field] of configs) {
    if (!files.has(path)) continue
    const state = configState(field, texts[path] ?? '')
    if (state === 'invalid') reasons.push(`请检查「${path}」中的 ${field} 配置。`)
    if (state !== 'empty') components.set(path, componentLabels[field])
  }
  if (isObject(manifest?.hooks) && Object.keys(manifest.hooks).length) components.set(manifestPath, '钩子')
  const ui = manifest?.interface
  for (const ref of [ui?.logo, ui?.logoDark, ui?.composerIcon, ...(ui?.screenshots ?? [])]) {
    if (ref === undefined) continue
    const path = relativePath(ref, errors)
    if (path && !files.has(path)) errors.push(`清单引用的文件「${path}」不存在。`)
  }
  for (const path of files) {
    const parts = path.split('/')
    const offset = parts[0] === 'skills' ? 2 : 0
    if (configs.has(path) || parts.at(-1) === '.gitkeep' || parts.slice(offset).join('/') === 'agents/openai.yaml') continue
    const label = implicit.get(parts[offset]?.toLowerCase() ?? '')
    if (label) components.set(parts.slice(0, offset + 1).join('/'), label)
  }
  return Array.from(components, ([path, label]) => ({ label, path }))
}

const documentationFile = /^(?:readme|license|notice)(?:\.(?:md|txt))?$/i

function inspectSkills(files: Set<string>, manifest: Manifest | undefined, errors: string[], reasons: string[]) {
  const root = relativePath(manifest?.skills ?? 'skills', errors, true)
  const prefix = root + '/'
  const paths = [...files].filter(path => path.startsWith(prefix) && path !== prefix + '.gitkeep').sort()
  const skills = paths.filter(path => path.endsWith('/SKILL.md')).map(path => ({ path, id: path.split('/').at(-2)! }))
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
export function inspectPluginStructure(paths: readonly string[], manifestText: string, configs: ConfigTexts = {}): PluginStructure {
  const errors = pluginPathErrors(paths)
  const reasons: string[] = []
  const files = new Set(paths)
  if (!files.has(manifestPath)) errors.push(`缺少插件清单 ${manifestPath}。`)
  const manifest = parseManifest(manifestText, errors)
  const components = inspectComponents(files, manifest, errors, reasons, configs)
  const skills = inspectSkills(files, manifest, errors, reasons)
  const unknown = Object.keys(manifest ?? {}).filter(key => !Object.hasOwn(manifestSchema.shape, key))
  if (unknown.length) reasons.push(`暂不支持清单字段 ${unknown.join('、')}。`)
  if (!skills.length && !components.length) reasons.push('请至少添加一个技能或配置一个插件组件。')
  const name = manifest?.name ?? ''
  return {
    name, version: manifest?.version ?? '', displayName: manifest?.interface?.displayName || name,
    description: manifest?.description || manifest?.interface?.shortDescription || '', authorName: manifest?.author?.name ?? '',
    skills, components, errors, reasons, executable: !errors.length && !reasons.length,
  }
}
