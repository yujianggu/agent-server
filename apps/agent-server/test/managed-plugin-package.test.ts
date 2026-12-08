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

  it('allows preview files while requiring runtime instructions in the skill body', () => {
    const files = [...packageFiles(manifest, entry + '\n[Checklist](references/checklist.md)'),
      file('skills/review/references/checklist.md', 'Review item A')]
    expect(() => validateManagedPlugin(manifest.name, { directories: [], files }, true))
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
