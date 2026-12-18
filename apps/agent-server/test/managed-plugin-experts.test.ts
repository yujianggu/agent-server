import { expect, it, vi } from 'vitest'
import type { ManagedSkillInstallation } from '@agent-server/protocol'
import { createExpertCapabilityCatalog, withInstalledExpertPlugins } from '../src/modules/experts/application/capabilities.js'
import { managedPluginExpertCapabilities } from '../src/modules/managed-plugins/expert-capabilities.js'
import { validateManagedPlugin } from '../src/modules/managed-plugins/validate-source.js'
import type { ManagedSkills } from '../src/modules/managed-skills/service.js'
import { ServiceError } from '../src/service-error.js'

const actor = { userId: 'owner' }
const binding = { pluginIds: ['managed-plugin/25/report'] }
const unavailable = { code: 'EXPERT_PLUGIN_INSTALLATION_UNAVAILABLE' }

function sample(version: number, guidance: string) {
  const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') })
  const manifest = { name: 'report', version: '1.0.0', skills: './skills/' }
  const snapshot = { commit: String(version).repeat(40), directories: [], files: [
    file('.codex-plugin/plugin.json', JSON.stringify(manifest)),
    file('skills/a/SKILL.md', '---\nname: a\ndescription: Test\n---\n' + guidance),
  ] }
  const { packageVersion, packageDigest } = validateManagedPlugin('report', snapshot, true)
  const installation: ManagedSkillInstallation = {
    source: 'market', version, commit: snapshot.commit, packageVersion, packageDigest, installedAt: '2026-01-01T00:00:00Z',
    skill: { workId: '25', id: 'report', name: 'Report', summary: 'Test' },
  }
  return { snapshot, installation }
}

function fixture(componentOnly = false) {
  const personal = sample(1, 'Personal guidance')
  const project = sample(2, 'Project guidance')
  const external = sample(3, 'External guidance')
  const projectOnly = { ...project.installation, skill: { ...project.installation.skill, workId: '31', id: 'other' } }
  const choose = (projectId?: string) => projectId === '2' ? project.installation : personal.installation
  const installation = vi.fn(async (_actor, _code, projectId?: string) => choose(projectId))
  const effectiveInstallations = vi.fn(async (_actor, projectId?: string) => {
    if (projectId === '77') throw new ServiceError('FORBIDDEN', 403)
    if (projectId === '3') return { items: [{ scope: 'project', projectId, source: 'repository',
      itemId: '52', skillCode: 'report', version: 3, commit: external.snapshot.commit }] }
    const pin = choose(projectId)
    return { items: [{ scope: projectId === '2' ? 'project' : 'user', projectId: projectId === '2' ? '2' : undefined,
      source: 'market', skillCode: 'report', version: pin.version, commit: pin.commit }] }
  })
  const repository = {
    installations: async () => componentOnly ? [{ ...personal.installation, pluginSkills: [] }] : [personal.installation],
    projectInstallations: async () => componentOnly ? [] : [project.installation, projectOnly],
    installation, effectiveInstallations,
    installedSource: async (_actor: unknown, _code: string, projectId?: string) => ({ branch: 'market/shared',
      path: 'plugins/report', commit: choose(projectId).commit, version: choose(projectId).version }),
  }
  const read = vi.fn(async (_branch, _path, commit: string) =>
    commit === project.snapshot.commit ? project.snapshot : personal.snapshot)
  const sources = vi.fn(async () => external.snapshot)
  const installed = managedPluginExpertCapabilities({ repository, git: { read } } as unknown as ManagedSkills, {
    list: async (_actor, scope) => scope === 'project' ? [{ itemId: '52', title: 'Report', summary: 'Report',
      sourceCode: 'ext', sourceName: 'External', authorName: null, installedAt: personal.installation.installedAt,
      ...(componentOnly && { pluginSkills: [] }), version: 3, projectId: '3', commit: external.snapshot.commit }] : [],
    sources,
  })
  const catalog = withInstalledExpertPlugins(createExpertCapabilityCatalog(), installed)
  return { catalog, effectiveInstallations, read, installation, personal, project, external, sources }
}

it('lists installed identities once, including project-only grants, and rejects unbound identities', async () => {
  const { catalog } = fixture()
  const result = await catalog.list(actor)
  expect(result.plugins.map(item => item.id)).toEqual(['managed-plugin/25/report', 'managed-plugin/31/other', 'repository-plugin/52'])
  expect((await catalog.list(actor, binding)).plugins).toEqual([result.plugins[0]])
  const validate = await catalog.prepareValidation!(actor)
  await validate({ pluginIds: ['managed-plugin/31/other'] })
  await expect(validate({ pluginIds: ['managed-plugin/26/report'] })).rejects.toMatchObject(unavailable)
})

it('honors project pins and personal fallback, checking even identical package versions again on retry', async () => {
  const { catalog, personal, project } = fixture()
  const first = await catalog.resolve(actor, binding)
  expect(first.instruction).toContain('Personal guidance')
  expect(first.refs[0]).toMatchObject({ version: '1.0.0', commit: personal.snapshot.commit, platformVersion: 1 })
  await expect(catalog.resolve(actor, binding, first.refs, '5')).resolves.toEqual(first)
  const result = await catalog.resolve(actor, binding, undefined, '2')
  expect(result.instruction).toContain('Project guidance')
  expect(result.refs[0]).toMatchObject({ projectId: '2', commit: project.snapshot.commit, platformVersion: 2 })
  await expect(catalog.resolve(actor, binding, first.refs, '2')).rejects.toMatchObject({ code: 'EXPERT_CAPABILITY_UNAVAILABLE' })
  await expect(catalog.resolve(actor, binding, [{ ...first.refs[0]!, commit: project.snapshot.commit }, first.refs[1]!]))
    .rejects.toMatchObject({ code: 'EXPERT_CAPABILITY_UNAVAILABLE' })
  await expect(catalog.resolve(actor, binding, undefined, '77')).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

it('rejects stale, forged, removed and different-source bindings, even if the code or bytes match', async () => {
  const { catalog, read, personal, installation, effectiveInstallations } = fixture()
  for (const id of ['managed-plugin/report', 'managed-plugin/25/report/sub', 'managed-plugin/26/report',
    'managed-plugin/25/other', 'managed-plugin/0/report', 'repository-plugin/52']) {
    await expect(catalog.resolve(actor, { pluginIds: [id] })).rejects.toMatchObject(unavailable)
  }
  await expect(catalog.resolve(actor, binding, undefined, '3')).rejects.toMatchObject(unavailable)
  expect(read).not.toHaveBeenCalled()
  installation.mockResolvedValueOnce({ ...personal.installation, packageDigest: '0'.repeat(64) })
  await expect(catalog.resolve(actor, binding)).rejects.toMatchObject(unavailable)
  effectiveInstallations.mockResolvedValueOnce({ items: [] })
  await expect(catalog.resolve(actor, binding)).rejects.toMatchObject(unavailable)
})

it('resolves only a matching external card and refuses to use changed or revoked pins', async () => {
  const { catalog, sources, personal, external } = fixture()
  const ext = { pluginIds: ['repository-plugin/52'] }
  const resolved = await catalog.resolve(actor, ext, undefined, '3')
  expect(resolved.instruction).toContain('External guidance')
  expect(sources).toHaveBeenCalledWith(actor, '52', '3')
  sources.mockResolvedValueOnce(personal.snapshot)
  await expect(catalog.resolve(actor, ext, undefined, '3')).rejects.toMatchObject(unavailable)
  sources.mockRejectedValueOnce(new ServiceError('NOT_FOUND', 404))
  await expect(catalog.resolve(actor, ext, undefined, '3')).rejects.toMatchObject(unavailable)
  expect(resolved.refs[0]?.digest).toBe(external.installation.packageDigest)
})

it('fails closed when project priority or the source changes during a remote read', async () => {
  const { catalog, effectiveInstallations, personal } = fixture()
  effectiveInstallations.mockResolvedValueOnce({ items: [{ scope: 'user', projectId: undefined,
    source: 'market', skillCode: 'report', version: 1, commit: personal.snapshot.commit }] })
  await expect(catalog.resolve(actor, binding, undefined, '2')).rejects.toMatchObject(unavailable)
  effectiveInstallations.mockResolvedValueOnce({ items: [{ scope: 'project', projectId: '3',
    source: 'repository', itemId: '52', skillCode: 'report', version: 3, commit: '3'.repeat(40) }] })
  effectiveInstallations.mockResolvedValueOnce({ items: [] })
  await expect(catalog.resolve(actor, { pluginIds: ['repository-plugin/52'] }, undefined, '3')).rejects.toMatchObject(unavailable)
})

it('keeps component-only installations out of expert choices and rejects stale bindings', async () => {
  const { catalog, external, sources } = fixture(true)
  expect((await catalog.list(actor)).plugins).toEqual([])
  const script = { path: 'scripts/task.py', content: Buffer.from('print(1)').toString('base64') }
  sources.mockResolvedValueOnce({ ...external.snapshot, files: [external.snapshot.files[0]!, script] })
  await expect(catalog.resolve(actor, { pluginIds: ['repository-plugin/52'] }, undefined, '3')).rejects.toMatchObject(unavailable)
})
