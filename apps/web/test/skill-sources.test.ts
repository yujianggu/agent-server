import { randomBytes } from 'node:crypto'
import { deflateRawSync } from 'node:zlib'
import { parse } from 'yaml'
import { describe, expect, it, vi } from 'vitest'
import { importSkillArchive, readSkillSourceText, withSkillSourceDirectory, withSkillSourceFile } from '../src/features/plugins/skill-sources'
import { importPluginArchive, initializePluginSources, pluginEntryPath, inspectPluginSources, appendPluginSkill, createPluginSkill, pluginSkillLabel, removePluginSkill } from '../src/features/plugins/plugin-sources'

type Entry = { path: string; text?: string; bytes?: Uint8Array; deflate?: boolean; descriptor?: boolean;
  attributes?: number; unpackedSize?: number; checksum?: number }

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function archive(entries: Entry[], name = 'notes.zip') {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const path = Buffer.from(entry.path)
    const contents = Buffer.from(entry.bytes ?? new TextEncoder().encode(entry.text ?? ''))
    const compressed = entry.deflate ? deflateRawSync(contents) : contents
    const flags = entry.descriptor ? 0x808 : 0x800
    const checksum = entry.checksum ?? crc32(contents)
    const size = entry.unpackedSize ?? contents.length
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(entry.deflate ? 8 : 0, 8)
    if (!entry.descriptor) {
      local.writeUInt32LE(checksum, 14)
      local.writeUInt32LE(compressed.length, 18)
      local.writeUInt32LE(size, 22)
    }
    local.writeUInt16LE(path.length, 26)
    const chunks = [local, path, compressed]
    if (entry.descriptor) {
      const descriptor = Buffer.alloc(16)
      descriptor.writeUInt32LE(0x08074b50)
      descriptor.writeUInt32LE(checksum, 4)
      descriptor.writeUInt32LE(compressed.length, 8)
      descriptor.writeUInt32LE(size, 12)
      chunks.push(descriptor)
    }
    locals.push(...chunks)

    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50)
    record.writeUInt16LE(0x314, 4)
    record.writeUInt16LE(20, 6)
    record.writeUInt16LE(flags, 8)
    record.writeUInt16LE(entry.deflate ? 8 : 0, 10)
    record.writeUInt32LE(checksum, 16)
    record.writeUInt32LE(compressed.length, 20)
    record.writeUInt32LE(size, 24)
    record.writeUInt16LE(path.length, 28)
    record.writeUInt32LE(entry.attributes ?? 0, 38)
    record.writeUInt32LE(offset, 42)
    central.push(record, path)
    offset += chunks.reduce((length, chunk) => length + chunk.length, 0)
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(central.reduce((length, record) => length + record.length, 0), 12)
  end.writeUInt32LE(offset, 16)
  return new File([Uint8Array.from(Buffer.concat([...locals, ...central, end]))], name)
}

describe('managed plugin sources', () => {
  it('initializes a plugin with four empty directories and only the five base files', async () => {
    const sources = initializePluginSources({ root: 'review', files: [] }, '整理周报', '周报助手')
    const files = new Map(sources.files.map(file => [file.path, file.contents]))
    expect([...files.keys()].sort()).toEqual([pluginEntryPath, '.mcp.json', '.app.json', 'README.md', 'CHANGELOG.md'].sort())
    expect(sources.directories).toEqual(['skills', 'hooks', 'scripts', 'assets'])
    expect(await files.get('README.md')!.text()).not.toMatch(/\/SKILL\.md|install\.sh|示例截图|assets\/screenshots|Python 3/)
    expect(JSON.parse(await files.get('.mcp.json')!.text())).toEqual({ mcpServers: {} })
    expect(JSON.parse(await files.get('.app.json')!.text())).toEqual({ apps: {} })
    expect(JSON.parse(await files.get(pluginEntryPath)!.text())).toEqual({
      name: 'review', description: '整理周报', version: '1.0.0', skills: './skills/',
      apps: './.app.json', mcpServers: './.mcp.json',
      interface: { displayName: '周报助手', shortDescription: '整理周报' },
    })
    const report = await inspectPluginSources(sources)
    expect(report.errors).toEqual([])
    expect(report.skills).toEqual([])
    expect(report.components).toEqual([])
    expect(report.executable).toBe(false)
    expect(() => initializePluginSources(sources, '说明', '标题')).toThrow('已有源文件')
    expect(() => initializePluginSources({ root: 'demo', files: [], directories: ['assets'] }, '说明', '标题')).toThrow('已有源文件')
  })

  it('allows the initialized template with skill instructions, a connector and an executable script', async () => {
    const source = initializePluginSources({ root: 'review', files: [] }, '整理周报', '周报助手')
    const skill = createPluginSkill({ id: 'report', name: '周报', summary: '生成报告' })
    const { sources, path } = await appendPluginSkill(source, skill)
    expect((await inspectPluginSources(sources)).executable).toBe(false)
    const entry = await sources.files.find(file => file.path === path)!.contents.text()
    const ready = withSkillSourceFile(sources, path, entry + '\n汇总进展。', true)
    expect(await inspectPluginSources(ready)).toMatchObject({ executable: true, reasons: [], errors: [] })
    for (const header of ['name: other\ndescription: 周报', 'name: report', 'name: [']) {
      const broken = withSkillSourceFile(ready, path, `---\n${header}\n---\n汇总进展。`, true)
      expect((await inspectPluginSources(broken)).executable).toBe(false)
    }
    const active = withSkillSourceFile(ready, '.mcp.json', '{"mcpServers":{"test":{}}}', true)
    const script = { path: 'skills/report/scripts/example.py', contents: new Blob(['print(1)']), executable: true }
    expect(await inspectPluginSources({ ...active, files: [...active.files, script] }))
      .toMatchObject({ executable: true, reasons: [], errors: [] })
    const invalid = withSkillSourceFile(ready, '.app.json', '{', true)
    expect((await inspectPluginSources(invalid)).executable).toBe(false)
  })

  it('recognizes the manifest at the archive root or below one outer directory', async () => {
    for (const prefix of ['', 'weekly-review/']) {
      const file = archive([
        { path: prefix + pluginEntryPath, text: '{"name":"review","version":"1.0.0","skills":"./skills/"}' },
        { path: prefix + 'skills/review/SKILL.md', text: '# 周报助手' },
      ])
      const result = await importPluginArchive(file, 'review')
      expect(result.files.map(entry => entry.path)).toEqual([pluginEntryPath, 'skills/review/SKILL.md'])
    }
  })

  it('retains hidden companion files for a connector-only package and rejects mixed roots', async () => {
    const manifest = { name: 'mail', version: '1.0.0', apps: './.app.json', mcpServers: './.mcp.json' }
    const entries = [{ path: 'package/' + pluginEntryPath, text: JSON.stringify(manifest) },
      { path: 'package/.app.json', text: '{}' }, { path: 'package/.mcp.json', text: '{}' }]
    const source = await importPluginArchive(archive(entries), 'mail')
    expect(source.root).toBe('mail')
    expect(source.files.map(file => file.path)).toEqual([pluginEntryPath, '.app.json', '.mcp.json'])
    const report = await inspectPluginSources(source)
    expect(report.executable).toBe(false)
    expect(report.skills).toHaveLength(0)
    expect(report.components).toEqual([])
    const custom = { ...manifest, apps: './config/apps.json' }
    const configured = withSkillSourceFile(source, pluginEntryPath, JSON.stringify(custom), true)
    const empty = withSkillSourceFile(configured, 'config/apps.json', '{}')
    expect((await inspectPluginSources(empty)).executable).toBe(false)
    const linked = withSkillSourceFile(empty, 'config/apps.json', '{"apps":{"calendar":{}}}', true)
    expect(await inspectPluginSources(linked)).toMatchObject({ executable: true, skills: [], reasons: [] })
    await expect(importPluginArchive(archive([...entries, { path: 'other/' + pluginEntryPath }]), 'mail'))
      .rejects.toThrow('一个插件')
  })

  it('adds a complete skill snapshot, rejects conflicts and removes only that skill', async () => {
    const source = initializePluginSources({ root: 'review', files: [] }, '周报', '整理周报')
    const skill = await importSkillArchive(archive([
      { path: 'SKILL.md', text: '---\nname: "review-plus"\ndescription: 新能力\n---\n\n内容' },
      { path: 'assets/' }, { path: 'assets/guide.png', bytes: new Uint8Array([7, 8]) },
    ], 'unrelated.zip'))
    const added = await appendPluginSkill(source, skill)
    expect(added.path).toBe('skills/review-plus/SKILL.md')
    expect(added.sources.files.at(-1)?.contents).toBe(skill.files.at(-1)?.contents)
    expect(added.sources.directories).toContain('skills/review-plus/assets')
    expect((await inspectPluginSources(added.sources)).skills.map(item => item.id)).toContain('review-plus')
    expect(source.files.some(file => file.path.startsWith('skills/review-plus/'))).toBe(false)
    await expect(appendPluginSkill(added.sources, skill)).rejects.toThrow('已存在')
    const removed = removePluginSkill(added.sources, added.path)
    expect(removed).toEqual(source)
    expect(() => removePluginSkill(added.sources, 'skills/../SKILL.md')).toThrow()
  })

  it('scaffolds an embedded skill with a stable code and quoted display metadata', async () => {
    const source = initializePluginSources({ root: 'review', files: [] }, '周报', '周报')
    const name = '周报 "汇总"'
    const summary = '报告: 本周进度\n# 重点'
    const skill = createPluginSkill({ id: 'report', name, summary })
    const { sources, path } = await appendPluginSkill(source, skill)
    expect(path).toBe('skills/report/SKILL.md')
    expect(sources.directories).toEqual([...source.directories!, 'skills/report/agents', 'skills/report/assets',
      'skills/report/references', 'skills/report/scripts'])
    expect(skill.files.map(file => file.path)).toEqual(['SKILL.md', 'agents/openai.yaml'])
    const entry = await sources.files.find(file => file.path === path)!.contents.text()
    expect(parse(entry.split('---')[1]!)).toEqual({ name: 'report', description: summary })
    expect(entry.endsWith('# ' + name + '\n')).toBe(true)
    const yaml = await sources.files.find(file => file.path === 'skills/report/agents/openai.yaml')!.contents.text()
    expect(parse(yaml)).toEqual({
      interface: { display_name: name, short_description: summary },
      policy: { allow_implicit_invocation: true }, dependencies: { tools: [] },
    })
    expect(await pluginSkillLabel(sources, { id: 'report', path })).toBe(name)
    expect(removePluginSkill(sources, path)).toEqual(source)
  })

  it('prefers a Chinese label and falls back safely for missing or invalid metadata', async () => {
    const skill = { id: 'report', path: 'skills/report/SKILL.md' }
    const path = 'skills/report/agents/openai.yaml'
    const base = withSkillSourceFile({ root: 'review', files: [] }, skill.path, '---\n# 注释\n---\n\n# 周报\n')
    expect(await pluginSkillLabel(base, skill)).toBe('周报')
    for (const value of ['[', '[]', 'Report']) {
      const sources = withSkillSourceFile(base, path, 'interface:\n  display_name: ' + value)
      expect(await pluginSkillLabel(sources, skill)).toBe('周报')
    }
    const named = withSkillSourceFile(base, path, 'interface:\n  display_name: 自动周报')
    expect(await pluginSkillLabel(named, skill)).toBe('自动周报')
    expect(await pluginSkillLabel(withSkillSourceFile(base, skill.path, '正文', true), skill)).toBe('report')
  })

  it('keeps empty headings, binary metadata and oversized instructions out of the skill label', async () => {
    const skill = { id: 'report', path: 'skills/report/SKILL.md' }
    const source = initializePluginSources({ root: 'review', files: [] }, '周报', '周报')
    const metadata = { path: 'skills/report/agents/openai.yaml', contents: new Blob([new Uint8Array([255])]) }
    const empty = withSkillSourceFile(source, skill.path, '#\n\n这是正文')
    expect(await pluginSkillLabel({ ...empty, files: [...empty.files, metadata] }, skill)).toBe(skill.id)
    const oversized = { path: skill.path, contents: new Blob(['# ' + '名'.repeat(6000)]), executable: true }
    const next = { ...source, files: [...source.files, oversized] }
    expect(await pluginSkillLabel(next, skill)).toBe(skill.id)
    expect((await inspectPluginSources(next)).reasons).toEqual(expect.arrayContaining([
      '单个技能的 SKILL.md 超过 16 KB。',
    ]))
  })

  it('protects existing plugin contents when a manifest or skill tree is invalid', async () => {
    const source = initializePluginSources({ root: 'review', files: [] }, '周报', '周报')
    const skill = createPluginSkill({ id: 'report', name: '周报', summary: '整理周报' })
    const invalid = withSkillSourceFile(source, pluginEntryPath, '{', true)
    expect((await inspectPluginSources(invalid)).errors.length).toBeGreaterThan(0)
    await expect(appendPluginSkill(invalid, skill)).rejects.toThrow('JSON')
    await expect(appendPluginSkill({ ...source, root: 'other' }, skill)).rejects.toThrow('插件代号')
    await expect(appendPluginSkill(source, { root: 'empty', files: [] })).rejects.toThrow('SKILL.md')
    const { sources, path } = await appendPluginSkill(source, skill)
    const nested = withSkillSourceFile(sources, 'skills/report/nested/SKILL.md', '# 周报')
    expect(() => removePluginSkill(nested, path)).toThrow('嵌套技能')
  })

  it('validates skill metadata and refuses to overwrite a custom skill root', async () => {
    const source = initializePluginSources({ root: 'review', files: [] }, '周报', '周报')
    const input = { id: 'report', name: '周报', summary: '生成报告' }
    expect(() => createPluginSkill({ ...input, id: '../outside' })).toThrow()
    expect(() => createPluginSkill({ ...input, summary: '  ' })).toThrow('技能说明')
    for (const name of [' ', '名'.repeat(81), '名\0称']) {
      expect(() => createPluginSkill({ ...input, name })).toThrow('技能名称')
    }
    const skill = createPluginSkill(input)
    const broken = withSkillSourceFile(skill, 'SKILL.md', '---\nname: ../bad\n---', true)
    await expect(appendPluginSkill(source, broken)).rejects.toThrow('SKILL.md')
    const custom = withSkillSourceFile(source, pluginEntryPath, '{"name":"review","skills":"./tools/"}', true)
    await expect(appendPluginSkill(custom, skill)).rejects.toThrow('skills/')
    const noSkills = withSkillSourceFile(source, pluginEntryPath, '{"name":"review","version":"1.0.0","label":"keep"}', true)
    const inserted = await appendPluginSkill(noSkills, skill)
    expect(JSON.parse(await inserted.sources.files[0]!.contents.text())).toMatchObject({ skills: './skills/', label: 'keep' })
  })

  it('reports a missing manifest and a mismatched plugin identifier', async () => {
    await expect(importPluginArchive(archive([{ path: 'SKILL.md', text: 'skill' }]), 'review'))
      .rejects.toThrow('.codex-plugin/plugin.json')
    await expect(importPluginArchive(archive([{ path: pluginEntryPath, text: '{"name":"other"}' }]), 'review'))
      .rejects.toThrow('插件代号')
  })
})

describe('skill ZIP import', () => {
  it('loads the files below a single skill root and reads stored and deflated text', async () => {
    const packageFile = archive([
      { path: 'meeting-notes/' },
      { path: 'meeting-notes/SKILL.md', text: '# 会议纪要' },
      { path: 'meeting-notes/references/模板.md', text: '# 模板', deflate: true, descriptor: true },
      { path: 'meeting-notes/assets/image.png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
      { path: '__MACOSX/._meeting-notes', bytes: new Uint8Array([0, 1]) },
    ])
    const sources = await importSkillArchive(packageFile)
    expect(sources.root).toBe('meeting-notes')
    expect(sources.files.map(file => file.path)).toEqual(['SKILL.md', 'references/模板.md', 'assets/image.png'])
    await expect(readSkillSourceText(sources.files[1]!)).resolves.toBe('# 模板')
    await expect(readSkillSourceText(sources.files[2]!)).resolves.toBeUndefined()
  })

  it('supports a flat archive and ignores Finder metadata', async () => {
    const sources = await importSkillArchive(archive([
      { path: 'SKILL.md', text: '# Example' },
      { path: '.DS_Store', bytes: new Uint8Array([0, 1]) },
    ]))
    expect(sources.root).toBe('notes')
    expect(sources.files.map(file => file.path)).toEqual(['SKILL.md'])
  })

  it('feeds a deflated entry to the native decoder in bounded chunks', async () => {
    const chunkSizes: number[] = []
    const NativeDecoder = DecompressionStream
    vi.stubGlobal('DecompressionStream', class {
      readonly writable: WritableStream<BufferSource>
      readonly readable: ReadableStream<Uint8Array>

      constructor(format: CompressionFormat) {
        const decoder = new NativeDecoder(format)
        const monitor = new TransformStream<BufferSource, BufferSource>({
          transform(chunk, controller) {
            chunkSizes.push(chunk.byteLength)
            controller.enqueue(chunk)
          },
        })
        this.writable = monitor.writable
        this.readable = monitor.readable.pipeThrough(decoder)
      }
    })
    const bytes = randomBytes(3_500)
    try {
      const sources = await importSkillArchive(archive([
        { path: 'SKILL.md', text: '# Example' },
        { path: 'assets/icon.png', bytes, deflate: true },
      ]))
      expect(Buffer.from(await sources.files[1]!.contents.arrayBuffer())).toEqual(bytes)
      expect(chunkSizes.length).toBeGreaterThan(1)
      expect(Math.max(...chunkSizes)).toBeLessThanOrEqual(1024)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each(['../outside.md', '/outside.md', 'refs/../outside.md', 'refs\\file.md'])(
    'rejects unsafe relative path %s', async path => {
      const upload = archive([{ path: 'SKILL.md', text: 'Draft' }, { path, text: 'Ignored' }])
      await expect(importSkillArchive(upload)).rejects.toThrow(/路径/)
    },
  )

  it.each([
    { entries: [{ path: 'SKILL.md', text: '  ' }] },
    { entries: [{ path: 'SKILL.md', bytes: new Uint8Array([0xff]) }] },
    { entries: [{ path: 'references/SKILL.md', text: 'x' }, { path: 'notes/SKILL.md', text: 'y' }] },
    { entries: [{ path: 'readme.md', text: 'x' }] },
  ])('requires exactly one root with a nonempty SKILL.md', async ({ entries }) => {
    await expect(importSkillArchive(archive(entries))).rejects.toThrow(/SKILL\.md/)
  })

  it('rejects symbolic links and conflicting file or directory names', async () => {
    const root = { path: 'SKILL.md', text: 'Draft' }
    await expect(importSkillArchive(archive([root, { path: 'alias', text: 'SKILL.md', attributes: 0xa1ff0000 }])))
      .rejects.toThrow(/符号链接/)
    await expect(importSkillArchive(archive([root, { path: 'refs/one.md' }, { path: 'Refs/two.md' }])))
      .rejects.toThrow(/冲突/)
    await expect(importSkillArchive(archive([root, { path: 'refs/one.md' }, { path: 'refs' }])))
      .rejects.toThrow(/冲突/)
  })

  it('rejects damaged data and enforces declared and actual expanded limits', async () => {
    const root = { path: 'SKILL.md', text: 'Draft' }
    await expect(importSkillArchive(archive([{ ...root, checksum: 123 }])))
      .rejects.toThrow(/校验/)
    await expect(importSkillArchive(archive([{ ...root, unpackedSize: 1048577 }])))
      .rejects.toThrow(/大小/)
    await expect(importSkillArchive(archive([{ ...root, deflate: true, unpackedSize: 1 }])))
      .rejects.toThrow(/大小/)
    await expect(importSkillArchive(new File(['broken'], 'notes.zip'))).rejects.toThrow(/ZIP/)
  })
})

describe('manually written skill files', () => {
  it('adds an empty directory and preserves it when a file is added inside it', () => {
    const sources = { root: 'notes', files: [], directories: ['references'] }
    const next = withSkillSourceDirectory(sources, 'references/examples')
    expect(next.directories).toEqual(['references', 'references/examples'])
    expect(sources.directories).toEqual(['references'])
    expect(next.files).toEqual([])
    const updated = withSkillSourceFile(next, 'references/examples/guide.md', '# Demo')
    expect(updated.directories).toEqual(next.directories)
    expect(updated.files.map(file => file.path)).toEqual(['references/examples/guide.md'])
  })

  it('rejects invalid paths and collisions with existing file or directory names', () => {
    const sources = withSkillSourceFile({ root: 'notes', files: [], directories: ['references'] }, 'examples/guide.md', '# Demo')
    expect(() => withSkillSourceDirectory(sources, 'references')).toThrow(/冲突/)
    expect(() => withSkillSourceDirectory(sources, 'Examples')).toThrow(/冲突/)
    expect(() => withSkillSourceDirectory(sources, 'examples/guide.md')).toThrow(/冲突/)
    expect(() => withSkillSourceDirectory(sources, 'examples/guide.md/nested')).toThrow(/冲突/)
    expect(() => withSkillSourceDirectory(sources, '../outside')).toThrow(/路径/)
  })

  it('creates and replaces file text without modifying the previous snapshot', async () => {
    const source = withSkillSourceFile({ root: 'notes', files: [] }, 'references/模板.md', '# 模板')
    const updated = withSkillSourceFile(source, 'references/模板.md', '# 更新', true)
    await expect(readSkillSourceText(source.files[0]!)).resolves.toBe('# 模板')
    await expect(readSkillSourceText(updated.files[0]!)).resolves.toBe('# 更新')
    expect(updated.files).toHaveLength(1)
  })

  it('rejects conflicting names, traversal, nonexistent edits, binary content and oversized text', () => {
    const source = withSkillSourceFile({ root: 'notes', files: [] }, 'references/guide.md', '')
    expect(() => withSkillSourceFile(source, 'References/another.md', '')).toThrow(/冲突/)
    expect(() => withSkillSourceFile(source, '../outside.md', '')).toThrow(/路径/)
    expect(() => withSkillSourceFile(source, 'SKILL.md', '', true)).toThrow(/不存在/)
    expect(() => withSkillSourceFile(source, 'SKILL.md', 'unreadable\0text')).toThrow(/文本/)
    expect(() => withSkillSourceFile(source, 'SKILL.md', '技'.repeat(400_000))).toThrow(/大小/)
  })
})
