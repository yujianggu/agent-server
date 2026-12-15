import { inspectPluginStructure, managedSkillIdSchema, newManagedSkillIdSchema, type PluginStructure } from '@agent-server/protocol'
import { appendSourceDirectory, importSourceArchive, readSkillSourceText, skillEntryPath,
  withSkillSourceFile, type SkillSources } from './skill-sources'

export const pluginEntryPath = '.codex-plugin/plugin.json'

export function initializePluginSources(sources: SkillSources, summary: string, title: string): SkillSources {
  if (sources.files.length || sources.directories?.length) throw new Error('此插件已有源文件或目录。')
  const id = sources.root
  const manifest = JSON.stringify({ name: id, description: summary, version: '1.0.0', skills: './skills/' }, null, 2)
  const heading = title.replace(/\s+/g, ' ').trim()
  const instruction = [
    '---', 'name: ' + JSON.stringify(id), 'description: ' + JSON.stringify(summary), '---', '',
    '# ' + heading, '', '先确认用户要处理的内容与期望输出，再根据用户提供的信息完成任务。',
    '缺少关键内容时，向用户说明需要补充的信息。', '',
  ].join('\n')
  return { ...sources, files: [
    { path: pluginEntryPath, contents: new Blob([manifest + '\n'], { type: 'application/json' }) },
    { path: `skills/${id}/SKILL.md`, contents: new Blob([instruction], { type: 'text/markdown;charset=utf-8' }) },
  ] }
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
  const report = inspectPluginStructure(sources.files.map(file => file.path), manifestText)
  let name = report.name
  if (!name) {
    try { name = JSON.parse(manifestText)?.name }
    catch { return report }
  }
  const errors = checkRoot && name && name !== sources.root
    ? ['插件清单的 name 必须与插件代号一致。', ...report.errors] : report.errors
  const reasons = [...report.reasons]
  if (sources.files.some(file => file.executable)) reasons.push('包内含有可执行文件。')
  if (report.skills.some(skill => sources.files.some(file => file.path === skill.path && file.contents.size > 16 * 1024))) {
    reasons.push('单个技能的 SKILL.md 超过 16 KB。')
  }
  return { ...report, errors, reasons, executable: report.executable && !errors.length && !reasons.length }
}

export function createPluginSkill(id: string, summary: string): SkillSources {
  const code = newManagedSkillIdSchema.safeParse(id)
  if (!code.success) throw new Error(code.error.issues[0]!.message)
  if (!summary.trim() || summary.length > 500) throw new Error('请填写 1 至 500 个字符的技能说明。')
  const entry = `---\nname: ${JSON.stringify(id)}\ndescription: ${JSON.stringify(summary.trim())}\n---\n\n# ${id}\n`
  return withSkillSourceFile({ root: id, files: [] }, skillEntryPath, entry)
}

async function embeddedSkillCode(skill: SkillSources) {
  const text = await sourceText(skill, skillEntryPath)
  const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!frontmatter) throw new Error('请在 SKILL.md 开头填写 name 和 description。')
  const { parseDocument } = await import('yaml')
  const yaml = parseDocument(frontmatter[1]!, { schema: 'failsafe', stringKeys: true })
  const id = managedSkillIdSchema.safeParse(yaml.get('name'))
  const description = yaml.get('description')
  if (yaml.errors.length || !id.success || typeof description !== 'string' || !description.trim() || description.length > 1024) {
    throw new Error('请检查 SKILL.md 中的 name 和 description。')
  }
  return id.data
}

export async function appendPluginSkill(sources: SkillSources, skill: SkillSources) {
  const id = await embeddedSkillCode(skill)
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
