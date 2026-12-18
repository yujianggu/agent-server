import { describe, expect, it } from 'vitest'
import { validateManagedPlugin } from '../src/modules/managed-plugins/validate-source.js'

const manifestPath = '.codex-plugin/plugin.json'
const skillPath = 'skills/review/SKILL.md'
const manifest = { name: 'weekly-review', version: '1.0.0', skills: './skills/' }
const entry = '---\nname: review\ndescription: Review updates\n---\n\nSummarize the updates.'
const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') })
const packageFiles = (config = manifest, skill = entry) => [file(manifestPath, JSON.stringify(config)), file(skillPath, skill)]

describe('managed plugin package', () => {
  it('locks every file and produces the same digest regardless of file order', () => {
    const files = [...packageFiles(), file('assets/readme.txt', 'Useful preview')]
    const first = validateManagedPlugin(manifest.name, { files, directories: [] }, true)
    expect(first.pluginSkills).toEqual([{ id: 'review', path: skillPath }])
    expect(first.skills.map(({ body }) => body)).toEqual(['Summarize the updates.'])
    expect(validateManagedPlugin(manifest.name, { files: [...files].reverse(), directories: [] }, true)).toEqual(first)
    const changed = [...packageFiles(), file('assets/readme.txt', 'Updated preview')]
    expect(validateManagedPlugin(manifest.name, { files: changed, directories: [] }, true).packageDigest).not.toBe(first.packageDigest)
  })

  it('validates the default empty connectors and includes their files and changelog in the package digest', () => {
    const config = { ...manifest, mcpServers: './.mcp.json', apps: './.app.json' }
    const directories = ['skills', 'hooks', 'scripts', 'assets']
    const files = [...packageFiles(config), file('.app.json', '{"apps":{}}'),
      file('.mcp.json', '{"mcpServers":{}}'), file('CHANGELOG.md', '# 更新记录')]
    const approved = validateManagedPlugin(manifest.name, { directories, files }, true)
    expect(approved.skills).toHaveLength(1)
    for (const replacement of [file('.app.json', '{}'), file('.mcp.json', '{}'), file('CHANGELOG.md', 'v2')]) {
      const changed = files.map(item => item.path === replacement.path ? replacement : item)
      expect(validateManagedPlugin(manifest.name, { directories, files: changed }, true).packageDigest)
        .not.toBe(approved.packageDigest)
    }
  })

  it('includes scripts and their executable bit in the digest and only loads skill instructions', () => {
    const script = file('skills/review/scripts/example.py', 'print("not instructions")')
    const files = [...packageFiles(), file('.mcp.json', '{"mcpServers":{"test":{}}}'),
      file('.app.json', '{"apps":{"test":{}}}'), file('hooks/hooks.json', '{}'),
      { ...file('scripts/install.sh', 'exit 1'), executable: true }]
    const validate = (executable: boolean) => validateManagedPlugin(manifest.name,
      { directories: [], files: [...files, { ...script, executable }] }, true)
    expect(validate(true).skills.map(skill => skill.body)).toEqual(['Summarize the updates.'])
    expect(validate(true).packageDigest).not.toBe(validate(false).packageDigest)
  })

  it.each([
    file('.app.json', 'broken'), { path: '.mcp.json', content: Buffer.from([255]).toString('base64') },
    { path: '.app.json', content: Buffer.concat([Buffer.from('{"apps":{"'), Buffer.from([255]), Buffer.from('":{}}}')]).toString('base64') },
    file('skills/review/../README.md', 'outside'),
  ])('rejects malformed files or paths at $path', extra => {
    expect(() => validateManagedPlugin(manifest.name, { directories: [], files: [...packageFiles(), extra] }, true))
      .toThrowError(expect.objectContaining({ code: 'PLUGIN_PACKAGE_INVALID' }))
  })

  it('validates references against the skill subtree without crossing into other paths', () => {
    const files = [...packageFiles(manifest, entry + '\n[Checklist](references/checklist.md)'),
      file('skills/review/references/checklist.md', 'Review item A')]
    expect(validateManagedPlugin(manifest.name, { directories: [], files }, true).skills).toHaveLength(1)
    expect(() => validateManagedPlugin(manifest.name, { directories: [], files: files.slice(0, 2) }, true))
      .toThrowError(expect.objectContaining({ code: 'PLUGIN_REFERENCE_UNAVAILABLE' }))
  })

  it('requires a matching manifest identity, semantic version, and at least one skill or component to generate a version', () => {
    expect(() => validateManagedPlugin('other-plugin', { directories: [], files: packageFiles() }, true))
      .toThrowError(expect.objectContaining({ code: 'PLUGIN_MANIFEST_NAME_MISMATCH' }))
    expect(() => validateManagedPlugin(manifest.name, { directories: [], files: packageFiles({ ...manifest, version: 'latest' }) }, true))
      .toThrowError(expect.objectContaining({ code: 'PLUGIN_PACKAGE_INVALID' }))
    const empty = { directories: ['skills'], files: [file(manifestPath, JSON.stringify(manifest))] }
    expect(validateManagedPlugin(manifest.name, empty, false).skills).toEqual([])
    expect(() => validateManagedPlugin(manifest.name, empty, true)).toThrowError(expect.objectContaining({ code: 'PLUGIN_PACKAGE_INVALID' }))
  })
})

describe('preview and execution boundaries', () => {
  it('installs components without inventing skill instructions', () => {
    const files = [
      file(manifestPath, JSON.stringify({ name: manifest.name, version: manifest.version, apps: './.app.json' })),
      file('.app.json', '{}'), file('scripts/preview.sh', '#!/bin/sh'), file('ui/widget.html', '<html />'),
    ]
    const source = { files, directories: ['.codex-plugin', 'scripts', 'ui'] }
    expect(validateManagedPlugin(manifest.name, source, false).skills).toEqual([])
    expect(validateManagedPlugin(manifest.name, source, true)).toMatchObject({ skills: [], pluginSkills: [] })
  })

  it('accepts metadata and SVG logo assets while rejecting dangling declarations and invalid paths', () => {
    const config = { ...manifest, author: { name: 'Example' }, interface: { logo: './assets/logo.svg' } }
    const files = [...packageFiles(config), file('assets/logo.svg', '<svg/>')]
    expect(validateManagedPlugin(manifest.name, { directories: [], files }, true).skills).toHaveLength(1)
    expect(() => validateManagedPlugin(manifest.name, { directories: [], files: packageFiles(config) }, false)).toThrow()
    expect(() => validateManagedPlugin(manifest.name, { directories: [], files: [...files, file('../x', '')] }, false)).toThrow()
    expect(() => validateManagedPlugin(manifest.name, { directories: ['.git'], files }, false)).toThrow()
  })
})

describe('strict runtime checks', () => {
  it('detects invalid UTF-8 and oversized manifest or instruction files', () => {
    const invalid = { path: manifestPath, content: Buffer.from([255]).toString('base64') }
    for (const files of [[invalid], [file(manifestPath, 'x'.repeat(16_385))], packageFiles(manifest, entry + 'x'.repeat(16_385))]) {
      expect(() => validateManagedPlugin(manifest.name, { directories: [], files }, true)).toThrowError(
        expect.objectContaining({ code: 'PLUGIN_PACKAGE_INVALID' }))
    }
  })

  it('saves the standard skill scaffold and requires instructions before activation', () => {
    const directories = ['agents', 'assets', 'references', 'scripts'].map(dir => 'skills/review/' + dir)
    const agent = file('skills/review/agents/openai.yaml', 'interface:\n  display_name: 代码审查\n')
    const skill = entry.replace('Summarize the updates.', '# 代码审查\n')
    const draft = { directories, files: [...packageFiles(manifest, skill), agent] }
    expect(validateManagedPlugin(manifest.name, draft, false).skills).toHaveLength(1)
    expect(() => validateManagedPlugin(manifest.name, draft, true)).toThrowError(
      expect.objectContaining({ code: 'SKILL_BODY_REQUIRED' }))
    const files = [...packageFiles(manifest, skill + '\n检查当前变更。'), agent]
    expect(validateManagedPlugin(manifest.name, { directories, files }, true).skills).toHaveLength(1)
  })

  it('accepts explicit empty script folders and validates the exact skill name in each entry', () => {
    const directories = ['skills', 'skills/review', 'skills/review/scripts']
    expect(validateManagedPlugin(manifest.name, { directories, files: packageFiles() }, true).skills).toHaveLength(1)
    const mismatched = packageFiles(manifest, entry.replace('name: review', 'name: another'))
    expect(() => validateManagedPlugin(manifest.name, { directories, files: mismatched }, true)).toThrowError(
      expect.objectContaining({ code: 'SKILL_ENTRY_NAME_MISMATCH' }))
  })

  it('cannot link to resources outside the current skill even in mixed plugins', () => {
    const files = [...packageFiles(manifest, entry + '\n[Secret](../other/file.md)'), file('skills/other/file.md', 'hidden'), file('scripts/update.sh', 'exit 0'),
      file('skills/other/SKILL.md', entry.replace('name: review', 'name: other'))]
    expect(() => validateManagedPlugin(manifest.name, { directories: [], files }, true)).toThrowError(
      expect.objectContaining({ code: 'PLUGIN_REFERENCE_UNAVAILABLE' }))
  })
})

it('checks a custom connector configuration before installing a plugin without skills', () => {
  const config = file(manifestPath, JSON.stringify({ ...manifest, apps: './config/apps.json' }))
  const validate = (text: string) => validateManagedPlugin(manifest.name,
    { files: [config, file('config/apps.json', text)], directories: [] }, true)
  expect(validate('{"apps":{"calendar":{"id":"calendar"}}}').skills).toEqual([])
  expect(() => validate('{}')).toThrowError(expect.objectContaining({ code: 'PLUGIN_PACKAGE_INVALID' }))
  expect(() => validate('broken')).toThrowError(expect.objectContaining({ code: 'PLUGIN_PACKAGE_INVALID' }))
})
