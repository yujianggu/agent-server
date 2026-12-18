import { expect, it } from 'vitest'
import { inspectPluginStructure } from '../src/index.js'

const manifest = '.codex-plugin/plugin.json'
const base = { name: 'sample', version: '1.0.1' }
const entry = 'skills/builds/SKILL.md'
const inspect = (paths: string[], fields: object = {}) =>
  inspectPluginStructure([manifest, ...paths], JSON.stringify({ ...base, ...fields }))

it('recognizes metadata, skill-local references, artwork and multiple skills as a single package', () => {
  const info = inspect([entry, 'skills/builds/agents/openai.yaml', 'skills/builds/references/sample.md',
    'assets/icon.svg', 'skills/config/SKILL.md', 'assets/logo.png', 'README.md', 'LICENSE.txt'], {
    author: { name: 'Example' }, description: 'Description', skills: './skills/', keywords: ['test'],
    homepage: 'https://example.org', repository: 'https://example.org/test', license: 'MIT',
    interface: { displayName: 'Build', shortDescription: 'Help', logo: './assets/logo.png', composerIcon: './assets/icon.svg' },
  })
  expect(info).toMatchObject({ ...base, displayName: 'Build', authorName: 'Example', description: 'Description',
    skills: [{ id: 'builds', path: entry }, { id: 'config', path: 'skills/config/SKILL.md' }],
    executable: true, components: [], reasons: [], errors: [] })
})

it('recognizes an app without skills and both declared and implicit components', () => {
  const app = inspectPluginStructure([manifest, '.app.json'], JSON.stringify({ ...base, apps: './.app.json' }),
    { '.app.json': '{"apps":{"calendar":{}}}' })
  expect(app).toMatchObject({ errors: [], executable: true, skills: [], components: [{ path: '.app.json' }] })
  expect(app.reasons).toEqual([])
  const paths = ['.app.json', '.mcp.json', 'hooks.json', 'scripts/run.sh', 'agents/design.md', 'commands/build.md', 'ui/index.html']
  const mixed = inspectPluginStructure([manifest, entry, ...paths], JSON.stringify({ ...base, skills: './skills/', apps: './.app.json' }),
    { '.app.json': '{"apps":{"calendar":{}}}', '.mcp.json': '{"mcpServers":{"sample":{}}}', 'hooks.json': '{"hooks":{"start":[]}}' })
  expect(mixed.executable).toBe(true)
  expect(mixed.errors).toEqual([])
  expect(mixed.components.map(item => item.path).sort()).toEqual(
    ['.app.json', '.mcp.json', 'agents', 'commands', 'hooks.json', 'scripts', 'ui'])
  const absent = inspect([entry], { mcpServers: './custom.json', skills: './skills/' })
  expect(absent.errors.join()).toContain('custom.json')
})

it('accepts root CHANGELOG.md and verified empty connector files, with or without declarations', () => {
  const paths = [manifest, entry, 'CHANGELOG.md', '.app.json', '.mcp.json']
  const fields = { ...base, skills: './skills/' }
  for (const declarations of [{}, { apps: './.app.json', mcpServers: '.mcp.json' }]) {
    const text = JSON.stringify({ ...fields, ...declarations })
    expect(inspectPluginStructure(paths, text).executable).toBe(false)
    for (const configs of [
      { '.app.json': '{}', '.mcp.json': '{}' },
      { '.app.json': '{ "apps": {} }\n', '.mcp.json': '{\r\n  "mcpServers": { }\r\n}' },
    ]) {
      expect(inspectPluginStructure(paths, text, configs)).toMatchObject({ errors: [], reasons: [], executable: true, components: [] })
    }
  }
  expect(inspect([entry, 'CHANGELOG.md'], fields).executable).toBe(true)
  expect(inspect([entry, 'CHANGELOG.sh'], fields).executable).toBe(true)
})

it('rejects malformed or misdeclared root connectors while retaining nested files', () => {
  const fields = { ...base, skills: './skills/' }
  const config = { '.app.json': '{}', '.mcp.json': '{}' }
  const paths = [manifest, entry, '.app.json', '.mcp.json']
  for (const text of ['', 'not json', '\u00a0{}', 'null', '[]', '{"apps":[]}', '{"other":{}}', '{"mcpServers":{}}',
    '{"apps":{"calendar":{}},"apps":{}}']) {
    const report = inspectPluginStructure(paths, JSON.stringify(fields), { ...config, '.app.json': text })
    expect(report).toMatchObject({ errors: [], executable: false, components: [{ path: '.app.json' }] })
  }
  for (const declaration of [{ hooks: './.app.json' }, { apps: './.mcp.json' }, { mcpServers: './.app.json' }]) {
    expect(inspectPluginStructure(paths, JSON.stringify({ ...fields, ...declaration }), config).executable).toBe(false)
  }
  for (const extra of ['.MCP.json', 'skills/builds/.app.json', 'scripts/run.sh']) {
    expect(inspectPluginStructure([manifest, entry, extra], JSON.stringify(fields), config).executable).toBe(true)
  }
  const missing = inspectPluginStructure([manifest, entry], JSON.stringify({ ...fields, apps: './.app.json' }), config)
  expect(missing.errors.join()).toContain('.app.json')
})

it('counts all skill entries, including nested skills, excluding test packages', () => {
  const many = inspect([...Array.from({ length: 55 }, (_, i) => 'skills/sdk-' + i + '/SKILL.md'),
    'fixtures/example/' + manifest, 'fixtures/example/skills/fake/SKILL.md'], { skills: './skills/' })
  expect(many.skills).toHaveLength(55)
  expect(many.reasons.join()).toContain('16')
  const nested = inspect(['skills/sdk/web/SKILL.md', 'skills/sdk/web/detail/SKILL.md'], { skills: 'skills' })
  expect(nested.errors).toEqual([])
  expect(nested.skills).toHaveLength(2)
  expect(nested.reasons.join()).toContain('嵌套')
  expect(nested.executable).toBe(false)
})

it('uses the declared custom skill root for previews, without enabling unrecognized layouts', () => {
  const info = inspect(['other/note/SKILL.md'], { skills: './other' })
  expect(info.skills).toEqual([{ path: 'other/note/SKILL.md', id: 'note' }])
  expect(info.executable).toBe(false)
})

it.each(['../outside', '/tmp/file', 'C:\\temp', '.git/config', 'bad//name', 'foo/../../bar', 'a/./b', 'git~1/test'])(
  'rejects unsafe entry and declaration paths: %s', path => {
    expect(inspect([path]).errors.length).toBeGreaterThan(0)
    expect(inspect([entry], { apps: path }).errors.length).toBeGreaterThan(0)
    expect(inspect([entry], { interface: { screenshots: [path] } }).errors.length).toBeGreaterThan(0)
  })

it('reports malformed manifests, conflicting names and incomplete declarations without throwing', () => {
  for (const text of ['[', 'null', '[]', '{}', '{"name":"A"}']) {
    expect(inspectPluginStructure([manifest], text).errors.length).toBeGreaterThan(0)
  }
  expect(inspectPluginStructure([], JSON.stringify(base)).errors.join()).toContain(manifest)
  expect(inspect([entry, entry.toLowerCase()]).errors.length).toBeGreaterThan(0)
  expect(inspect([entry, 'skills']).errors.length).toBeGreaterThan(0)
  expect(inspect(['skills/x/abc.md'], { skills: './skills/' }).executable).toBe(false)
  expect(inspect([entry], { skills: 'skills', unknownRuntime: true }).executable).toBe(false)
  expect(inspect([], { hooks: {} }).executable).toBe(false)
})

it('distinguishes passive metadata from executable components in skills and previews', () => {
  expect(inspect([entry, 'agents/openai.yaml', 'skills/builds/agents/openai.yaml'], { skills: 'skills' })).toMatchObject({
    executable: true, components: [], reasons: [],
  })
  const active = inspect([entry, 'skills/builds/agents/task.md'], { skills: 'skills' })
  expect(active.executable).toBe(true)
  expect(active.components).toContainEqual({ label: '代理', path: 'skills/builds/agents' })
  expect(inspect([entry, 'skills/builds/scripts/task.json'], { skills: 'skills' }).components)
    .toContainEqual({ label: '脚本', path: 'skills/builds/scripts' })
  expect(inspect([entry, 'skills/builds/commands/test.md'], { skills: 'skills' }).executable).toBe(true)
})

it('rejects lookalike paths and escaped relative paths including declaration targets', () => {
  for (const path of ['skills/Builds/note.md', 'skills/builds/ SKILL.md', 'skills/../file', 'skills/\u0000file', entry]) {
    expect(inspect([entry, path]).errors.length).toBeGreaterThan(0)
  }
  expect(inspect([entry], { skills: './skills/../../outside' }).errors.length).toBeGreaterThan(0)
})

it('treats a README in the skills root as documentation, not a missing skill entry', () => {
  const info = inspect([entry, 'skills/README.md'], { skills: './skills/' })
  expect(info.skills).toEqual([{ id: 'builds', path: entry }])
  expect(info.reasons).toEqual([])
  expect(info.executable).toBe(true)
})

it('previews inline hooks as a manifest component without loading them', () => {
  const report = inspect([], { hooks: { start: ['sample'] } })
  expect(report).toMatchObject({ name: 'sample', errors: [], executable: true,
    components: [{ label: '钩子', path: manifest }] })
  expect(inspect([entry], { hooks: 42 }).errors.length).toBeGreaterThan(0)
})

it('preserves a Git placeholder in an external package without allowing a placeholder directory', () => {
  const report = inspect([entry, 'assets/.gitkeep'], { skills: './skills/' })
  expect(report).toMatchObject({ errors: [], executable: true, skills: [{ id: 'builds', path: entry }] })
  expect(inspect(['assets/.gitkeep/file']).errors.length).toBeGreaterThan(0)
  expect(inspect([entry], { apps: 'assets/.gitkeep' }).errors.length).toBeGreaterThan(0)
})

it('checks declared component files and ignores empty directories in component-only packages', () => {
  const paths = [manifest, 'config/services.json', 'skills/.gitkeep', 'hooks/hooks.json']
  const text = JSON.stringify({ ...base, mcpServers: './config/services.json' })
  const inspectConfig = (mcp: string, hooks = '{}') =>
    inspectPluginStructure(paths, text, { 'config/services.json': mcp, 'hooks/hooks.json': hooks })
  expect(inspectConfig('{"mcpServers":{"local":{"command":"example"}}}')).toMatchObject({
    executable: true, skills: [], components: [{ label: 'MCP', path: 'config/services.json' }],
  })
  expect(inspectConfig('{}', '{"hooks":{"start":[{}]}}').executable).toBe(true)
  expect(inspectConfig('{}', '{"hooks":{}}').executable).toBe(false)
  expect(inspectConfig('not json', '{"hooks":{"start":[{}]}}').executable).toBe(false)
  expect(inspectConfig('{"mcpServers":{"invalid":null}}').executable).toBe(false)
  expect(inspectConfig('{"mcpServers":{"local":{}}}', 'not json').executable).toBe(false)
})
