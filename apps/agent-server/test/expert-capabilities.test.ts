import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createExpertCapabilityCatalog } from '../src/modules/experts/application/capabilities.js'

const actor = { workspaceId: 'quality', userId: 'owner' }
const skillFile = 'quality/skills/intake/SKILL.md'
const skill = [
  '---', 'name: intake', 'description: Walk through quality report intake', '---', '',
  'Ask for the batch identifier and observed defect before drafting the report.',
].join('\n')
const manifestFile = 'quality/.codex-plugin/plugin.json'
const digest = (content: string) => createHash('sha256').update(content).digest('hex')
const manifest = JSON.stringify({ name: 'quality', version: '1.0.0', skills: './skills/' })
const plugin = {
  id: 'quality', name: '质量受理', version: '1.0.0', directory: 'quality', manifestSha256: digest(manifest),
  workspaceIds: ['quality'], userIds: ['owner'],
  skills: [{ id: 'intake', version: '1.0.0', file: 'skills/intake/SKILL.md', sha256: digest(skill) }],
}
const standalone = {
  id: 'intake', name: '受理规范', version: '1.0.0', file: skillFile, sha256: digest(skill), workspaceIds: ['quality'],
}
const binding = { skillIds: ['intake'], pluginIds: ['quality'] }

const cleanup: string[] = []
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

async function fixture(pluginManifest = manifest) {
  const directory = await mkdtemp(join(tmpdir(), 'expert-capabilities-'))
  cleanup.push(directory)
  const file = join(directory, 'catalog.json')
  await Promise.all([
    mkdir(dirname(join(directory, skillFile)), { recursive: true }),
    mkdir(dirname(join(directory, manifestFile)), { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(directory, skillFile), skill),
    writeFile(join(directory, manifestFile), pluginManifest),
  ])
  const configure = (contents: unknown = { skills: [standalone], plugins: [plugin] }) => writeFile(file, JSON.stringify(contents))
  await configure()
  return { directory, configure, catalog: createExpertCapabilityCatalog(file) }
}

describe('expert capability catalog', () => {
  it('returns safe metadata for installed and authorized capabilities', async () => {
    const { catalog } = await fixture()
    await expect(createExpertCapabilityCatalog().list(actor)).resolves.toEqual({ skills: [], plugins: [] })
    await expect(catalog.list(actor)).resolves.toEqual({
      skills: [{ id: 'intake', name: '受理规范', version: '1.0.0' }],
      plugins: [{ id: 'quality', name: '质量受理', version: '1.0.0' }],
    })
    await expect(catalog.list({ ...actor, userId: 'member' })).resolves.toMatchObject({ plugins: [] })
    await expect(catalog.list({ ...actor, workspaceId: 'engineering' })).resolves.toEqual({ skills: [], plugins: [] })
  })

  it('loads verified skill guidance once and records each binding source and version', async () => {
    const { catalog } = await fixture()
    const context = await catalog.resolve(actor, binding)
    expect(context.instruction?.match(/Ask for the batch identifier/g)).toHaveLength(1)
    expect(context.refs).toEqual([
      { kind: 'skill', id: 'intake', version: '1.0.0', digest: digest(skill) },
      { kind: 'plugin', id: 'quality', version: '1.0.0', digest: digest(manifest) },
      { kind: 'skill', id: 'intake', version: '1.0.0', digest: digest(skill), pluginId: 'quality' },
    ])
    await expect(catalog.resolve(actor, binding, context.refs)).resolves.toEqual(context)
  })

  it('deduplicates identical skill content even when a plugin exposes it under another identifier', async () => {
    const { catalog, configure } = await fixture()
    await configure({ skills: [standalone], plugins: [{ ...plugin, skills: [{ ...plugin.skills[0], id: 'quality-intake' }] }] })
    const context = await catalog.resolve(actor, binding)
    expect(context.instruction?.match(/Ask for the batch identifier/g)).toHaveLength(1)
    expect(context.refs.map(({ id }) => id)).toEqual(['intake', 'quality', 'quality-intake'])
  })

  it('fails closed when deployers revoke access or publish another version', async () => {
    const { catalog, configure } = await fixture()
    const context = await catalog.resolve(actor, binding)
    await expect(catalog.resolve({ ...actor, userId: 'member' }, binding, context.refs))
      .rejects.toMatchObject({ code: 'EXPERT_CAPABILITY_UNAVAILABLE', status: 422 })

    await configure({ skills: [{ ...standalone, version: '1.1.0' }], plugins: [plugin] })
    await expect(catalog.resolve(actor, { skillIds: ['intake'] }, context.refs.slice(0, 1)))
      .rejects.toMatchObject({ code: 'EXPERT_CAPABILITY_UNAVAILABLE', status: 422 })

    await configure({ skills: [standalone], plugins: [] })
    await expect(catalog.resolve(actor, binding, context.refs))
      .rejects.toMatchObject({ code: 'EXPERT_CAPABILITY_UNAVAILABLE', status: 422 })
  })

  it('rejects changed bytes, symlink substitution, and tool manifests', async () => {
    const toolManifest = JSON.stringify({ name: 'quality', version: '1.0.0', skills: './skills/', mcpServers: './mcp.json' })
    const { catalog, directory, configure } = await fixture(toolManifest)
    await configure({ skills: [standalone], plugins: [{ ...plugin, manifestSha256: digest(toolManifest) }] })
    await expect(catalog.resolve(actor, { pluginIds: ['quality'] }))
      .rejects.toMatchObject({ code: 'EXPERT_CAPABILITY_UNAVAILABLE', status: 422 })

    await writeFile(join(directory, skillFile), `${skill}\nChanged instructions.`)
    await expect(catalog.resolve(actor, { skillIds: ['intake'] }))
      .rejects.toMatchObject({ code: 'EXPERT_CAPABILITY_UNAVAILABLE', status: 422 })

    await writeFile(join(directory, 'copied-skill.md'), skill)
    await rm(join(directory, skillFile))
    await symlink(join(directory, 'copied-skill.md'), join(directory, skillFile))
    await expect(catalog.list(actor)).resolves.toEqual({ skills: [], plugins: [] })
  })
})
