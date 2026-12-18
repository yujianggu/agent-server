import { hasSkillInstructions, inspectPluginStructure, pluginConfigPaths, managedSkillIdSchema, managedSkillCreateSchema,
  type ManagedSkillCreateInput, type PluginStructure } from '@agent-server/protocol'
import { appendSourceDirectory, importSourceArchive, readSkillSourceText, skillEntryPath, standardSkillDirectories,
  withSkillSourceFile, type SkillSourceFile, type SkillSources } from './skill-sources'

export const pluginEntryPath = '.codex-plugin/plugin.json'
export const standardPluginDirectories = ['skills', 'hooks', 'scripts', 'assets'] as const
const skillEntryLimit = 16 * 1024

function textFile(path: string, body: string, type = 'text/plain;charset=utf-8'): SkillSourceFile {
  return { path, contents: new Blob([body.trimEnd() + '\n'], { type }) }
}

export function initializePluginSources(sources: SkillSources, summary: string, title: string): SkillSources {
  if (sources.files.length || sources.directories?.length) throw new Error('此插件已有源文件或目录。')
  const heading = title.replace(/\s+/g, ' ').trim()
  const manifest = {
    name: sources.root, description: summary, version: '1.0.0', skills: './skills/',
    mcpServers: './.mcp.json', apps: './.app.json',
    interface: { displayName: heading, shortDescription: summary },
  }
  const json = (path: string, data: object) => textFile(path, JSON.stringify(data, null, 2), 'application/json')
  return {
    ...sources,
    directories: standardPluginDirectories,
    files: [
      json(pluginEntryPath, manifest), json('.mcp.json', { mcpServers: {} }), json('.app.json', { apps: {} }),
      textFile('README.md', `# ${heading}

${summary}

## 使用说明

在插件详情页展开「新建技能」，可导入技能 ZIP、从「我的技能」添加或新增技能。
应用和 MCP 配置默认为空，请按需配置，切勿提交访问令牌。
安装会保留插件的全部文件，不会自动执行脚本、触发钩子或启动服务。`),
      textFile('CHANGELOG.md', '# 更新记录\n\n## 1.0.0\n\n- 初始化插件目录。'),
    ],
  }
}

export async function importPluginArchive(file: File, pluginId: string): Promise<SkillSources> {
  const sources = await importSourceArchive(file, pluginEntryPath, '压缩包需包含一个插件，且根目录下须有 .codex-plugin/plugin.json。')
  const result = { ...sources, root: pluginId }
  const report = await inspectPluginSources(result)
  if (report.errors.length) throw new Error(report.errors.join(' '))
  return result
}

async function sourceText(sources: SkillSources, path: string) {
  const entry = sources.files.find(item => item.path === path)
  return (entry && await readSkillSourceText(entry)) ?? ''
}

export async function inspectPluginSources(sources: SkillSources, checkRoot = true): Promise<PluginStructure> {
  const manifestText = await sourceText(sources, pluginEntryPath)
  const configs = await Promise.all(pluginConfigPaths(manifestText).map(async path => [path, await sourceText(sources, path)] as const))
  const report = inspectPluginStructure(sources.files.map(file => file.path), manifestText, Object.fromEntries(configs))
  let name = report.name
  if (!name) {
    try { name = JSON.parse(manifestText)?.name }
    catch { return report }
  }
  const errors = checkRoot && name && name !== sources.root
    ? ['插件清单的 name 必须与插件代号一致。', ...report.errors] : report.errors
  const reasons = [...report.reasons]
  if (report.skills.some(skill => sources.files.some(file => file.path === skill.path && file.contents.size > skillEntryLimit))) {
    reasons.push('单个技能的 SKILL.md 超过 16 KB。')
  }
  if (report.executable && !reasons.length) {
    const reason = await skillInstallationIssue(sources, report.skills)
    if (reason) reasons.push(reason)
  }
  return { ...report, errors, reasons, executable: report.executable && !errors.length && !reasons.length }
}

const agentPath = 'agents/openai.yaml'
const frontmatterPattern = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

export function createPluginSkill(input: ManagedSkillCreateInput): SkillSources {
  const result = managedSkillCreateSchema.safeParse(input)
  if (!result.success) {
    const issue = result.error.issues[0]!
    if (issue.path[0] === 'name') throw new Error('请填写 1 至 80 个字符的技能名称。')
    if (issue.path[0] === 'summary') throw new Error('请填写 1 至 500 个字符的技能说明。')
    throw new Error(issue.message)
  }
  const { id, name, summary } = result.data
  const title = name.replace(/\s+/g, ' ')
  const entry = `---\nname: ${JSON.stringify(id)}\ndescription: ${JSON.stringify(summary)}\n---\n\n# ${title}`
  const agent = `interface:
  display_name: ${JSON.stringify(title)}
  short_description: ${JSON.stringify(summary)}

policy:
  allow_implicit_invocation: true

dependencies:
  tools: []`
  return { root: id, directories: standardSkillDirectories, files: [
    textFile(skillEntryPath, entry, 'text/markdown;charset=utf-8'), textFile(agentPath, agent),
  ] }
}

async function skillDisplayName(sources: SkillSources, path: string) {
  const file = sources.files.find(item => item.path === path)
  if (!file || file.contents.size > 64 * 1024) return ''
  const { parseDocument } = await import('yaml')
  const yaml = parseDocument(await readSkillSourceText(file) ?? '', { schema: 'failsafe', stringKeys: true })
  const name = yaml.getIn(['interface', 'display_name'])
  return !yaml.errors.length && typeof name === 'string' ? name.trim() : ''
}

export async function pluginSkillLabel(sources: SkillSources, { id, path }: PluginStructure['skills'][number]) {
  const chinese = /\p{Script=Han}/u
  const display = await skillDisplayName(sources, path.slice(0, -skillEntryPath.length) + agentPath)
  if (chinese.test(display)) return display
  const entry = sources.files.find(file => file.path === path)
  if (!entry || entry.contents.size > skillEntryLimit) return display || id
  const body = (await readSkillSourceText(entry) ?? '').replace(frontmatterPattern, '')
  const heading = /^#[ \t]+(.+)$/m.exec(body)?.[1]?.trim() ?? ''
  return chinese.test(heading) ? heading : display || heading || id
}

async function skillInstallationIssue(sources: SkillSources, skills: PluginStructure['skills']) {
  for (const { id, path } of skills) {
    const text = await sourceText(sources, path)
    const entry = await parseEmbeddedSkill(text).catch(() => undefined)
    if (!entry || entry.id !== id) return `请检查「${path}」中的 name 和 description，name 须与技能目录名一致。`
    if (!hasSkillInstructions(entry.body)) return `请在「${path}」中补充技能正文。`
  }
}

async function parseEmbeddedSkill(text: string) {
  const frontmatter = frontmatterPattern.exec(text)
  if (!frontmatter) throw new Error('请在 SKILL.md 开头填写 name 和 description。')
  const { parseDocument } = await import('yaml')
  const yaml = parseDocument(frontmatter[1]!, { schema: 'failsafe', stringKeys: true })
  const id = managedSkillIdSchema.safeParse(yaml.get('name'))
  const description = yaml.get('description')
  if (yaml.errors.length || !id.success || typeof description !== 'string' || !description.trim() || description.length > 1024) {
    throw new Error('请检查 SKILL.md 中的 name 和 description。')
  }
  return { id: id.data, body: text.slice(frontmatter[0].length) }
}

export async function appendPluginSkill(sources: SkillSources, skill: SkillSources) {
  const { id } = await parseEmbeddedSkill(await sourceText(skill, skillEntryPath))
  const text = await sourceText(sources, pluginEntryPath)
  let manifest: Record<string, unknown>
  try { manifest = JSON.parse(text) }
  catch { throw new Error('请先修复插件清单中的 JSON。') }
  if (!manifest || manifest.name !== sources.root) throw new Error('插件清单的 name 必须与插件代号一致。')
  if (manifest.skills !== undefined && (typeof manifest.skills !== 'string' || !/^(?:\.\/)?skills\/?$/.test(manifest.skills))) {
    throw new Error('此插件使用自定义技能目录，仅支持向 skills/ 添加技能。')
  }
  const base = manifest.skills ? sources : withSkillSourceFile(sources, pluginEntryPath,
    JSON.stringify({ ...manifest, skills: './skills/' }, null, 2) + '\n', true)
  const next = appendSourceDirectory(base, 'skills/' + id, skill)
  const report = await inspectPluginSources(next)
  if (report.errors.length) throw new Error(report.errors.join(' '))
  return { sources: next, path: 'skills/' + id + '/' + skillEntryPath }
}

export function removePluginSkill(sources: SkillSources, entryPath: string): SkillSources {
  const id = entryPath.split('/')[1]
  if (!managedSkillIdSchema.safeParse(id).success || entryPath !== `skills/${id}/SKILL.md`
    || !sources.files.some(file => file.path === entryPath)) throw new Error('请选择插件内的有效技能。')
  const directory = 'skills/' + id
  const outside = (path: string) => path !== directory && !path.startsWith(directory + '/')
  if (sources.files.some(file => !outside(file.path) && file.path !== entryPath && file.path.endsWith('/SKILL.md'))) {
    throw new Error('目录包含嵌套技能，请先核对源文件。')
  }
  return { ...sources, files: sources.files.filter(file => outside(file.path)), directories: sources.directories?.filter(outside) }
}
