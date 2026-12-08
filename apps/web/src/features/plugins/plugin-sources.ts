import { importSourceArchive, readSkillSourceText, type SkillSources } from './skill-sources'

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
  const manifest = sources.files.find(entry => entry.path === pluginEntryPath)
  let document: unknown
  try { document = JSON.parse((manifest && await readSkillSourceText(manifest)) ?? '') }
  catch { throw new Error('插件清单需为有效的 UTF-8 JSON 文件。') }
  if (typeof document !== 'object' || !document || !('name' in document) || document.name !== pluginId) {
    throw new Error('插件清单的 name 必须与插件代号一致。')
  }
  return sources
}
