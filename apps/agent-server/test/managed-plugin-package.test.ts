import { describe, expect, it } from 'vitest'
import { validateManagedPlugin } from '../src/modules/managed-plugins/validate-source.js'

const manifestPath = '.codex-plugin/plugin.json'
const skillPath = 'skills/review/SKILL.md'
const manifest = { name: 'weekly-review', version: '1.0.0', skills: './skills/' }
const entry = '---\nname: review\ndescription: Review updates\n---\n\nSummarize the updates.'
const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') })
const packageFiles = (config = manifest, skill = entry) => [file(manifestPath, JSON.stringify(config)), file(skillPath, skill)]

describe('managed pure skill plugin package', () => {
  it('locks every file and produces the same digest regardless of file order', () => {
    const files = [...packageFiles(), file('assets/readme.txt', 'Useful preview')]
    const first = validateManagedPlugin(manifest.name, { files, directories: [] }, true)
    expect(first.pluginSkills).toEqual([{ id: 'review', path: skillPath }])
    expect(first.skills.map(({ body }) => body)).toEqual(['Summarize the updates.'])
    expect(validateManagedPlugin(manifest.name, { files: [...files].reverse(), directories: [] }, true)).toEqual(first)
    const changed = [...packageFiles(), file('assets/readme.txt', 'Updated preview')]
    expect(validateManagedPlugin(manifest.name, { files: changed, directories: [] }, true).packageDigest).not.toBe(first.packageDigest)
  })

  it.each([
    file('.mcp.json', '{}'), file('skills/review/scripts/example.sh', 'exit 0'), file('skills/review/../README.md', 'outside'),
    { ...file('assets/README.md', 'preview'), executable: true },
  ])('rejects unsupported files at $path', extra => {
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

  it('requires a matching manifest identity, semantic version, and at least one skill to generate a version', () => {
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
  it('allows static previews without accepting mixed packages for execution', () => {
    const files = [
      file(manifestPath, JSON.stringify({ name: manifest.name, version: manifest.version, apps: './.app.json' })),
      file('.app.json', '{}'), file('scripts/preview.sh', '#!/bin/sh'), file('ui/widget.html', '<html />'),
    ]
    const source = { files, directories: ['.codex-plugin', 'scripts', 'ui'] }
    expect(validateManagedPlugin(manifest.name, source, false).skills).toEqual([])
    expect(() => validateManagedPlugin(manifest.name, source, true)).toThrowError(expect.objectContaining({ code: 'PLUGIN_PACKAGE_INVALID' }))
  })

  it('accepts metadata and SVG logo assets while rejecting dangling declarations and executable bits', () => {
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

  it('accepts explicit empty script folders and validates the exact skill name in each entry', () => {
    const directories = ['skills', 'skills/review', 'skills/review/scripts']
    expect(validateManagedPlugin(manifest.name, { directories, files: packageFiles() }, true).skills).toHaveLength(1)
    const mismatched = packageFiles(manifest, entry.replace('name: review', 'name: another'))
    expect(() => validateManagedPlugin(manifest.name, { directories, files: mismatched }, true)).toThrowError(
      expect.objectContaining({ code: 'SKILL_ENTRY_NAME_MISMATCH' }))
  })

  it('cannot link to resources outside the current skill or execute an inactive preview', () => {
    const files = [...packageFiles(manifest, entry + '\n[Secret](../other/file.md)'), file('skills/other/file.md', 'hidden'),
      file('skills/other/SKILL.md', entry.replace('name: review', 'name: other'))]
    expect(() => validateManagedPlugin(manifest.name, { directories: [], files }, true)).toThrowError(
      expect.objectContaining({ code: 'PLUGIN_REFERENCE_UNAVAILABLE' }))
    const inactive = { files: [...packageFiles(), { ...file('assets/doc.txt', 'preview'), executable: true }], directories: [] }
    expect(validateManagedPlugin(manifest.name, inactive, false).skills).toEqual([])
    expect(() => validateManagedPlugin(manifest.name, inactive, true)).toThrowError(expect.objectContaining({ code: 'PLUGIN_PACKAGE_INVALID' }))
  })
})
