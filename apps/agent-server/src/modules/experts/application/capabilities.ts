import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { ExpertCapabilities } from '@agent-server/protocol'
import { z } from 'zod'
import { ServiceError } from '../../../service-error.js'
import type { Actor } from '../../conversations/ports/conversation-repository.js'

const maxCatalogBytes = 64 * 1024
const maxSkillBytes = 16 * 1024
const maxGuidanceLength = 64_000
const maxSkillsPerExpert = 40
const unavailable = (status = 422) => new ServiceError('EXPERT_CAPABILITY_UNAVAILABLE', status)

const capabilityId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._@:-]{0,127}$/)
const version = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/)
const checksum = z.string().regex(/^[0-9a-f]{64}$/)
const name = z.string().trim().min(1).max(80).refine((value) => !/[\u0000-\u001f\u007f]/u.test(value))
const pathSegment = /^[A-Za-z0-9_.-]+$/
const relativePath = z.string().min(1).max(400).transform((value) => value.replace(/^\.\//, '').replace(/\/$/, ''))
  .refine((value) => value.split('/').every((part) => part !== '.' && part !== '..' && pathSegment.test(part)))
const skillPath = relativePath.refine((value) => value.endsWith('/SKILL.md'))
const scopedActorIds = z.array(z.string().min(1).max(128)).nonempty().max(100).optional()
const audience = { userIds: scopedActorIds }
const pinnedSkill = z.strictObject({ id: capabilityId, version, file: skillPath, sha256: checksum })
const catalogSkill = pinnedSkill.extend({ name, ...audience })
const catalogPlugin = z.strictObject({
  id: capabilityId, name, version, directory: relativePath, manifestSha256: checksum, ...audience,
  skills: z.array(pinnedSkill).nonempty().max(16),
})
const catalogSchema = z.strictObject({
  skills: z.array(catalogSkill).max(100).default([]),
  plugins: z.array(catalogPlugin).max(100).default([]),
})
const pluginManifestSchema = z.strictObject({
  name: z.string().min(1).max(128), version, skills: relativePath,
  description: z.string().optional(), author: z.unknown().optional(), homepage: z.string().optional(),
  repository: z.string().optional(), license: z.string().optional(), keywords: z.array(z.string()).optional(),
  interface: z.unknown().optional(),
})

type CatalogSkill = z.output<typeof catalogSkill>
type CatalogPlugin = z.output<typeof catalogPlugin>
type Catalog = z.output<typeof catalogSchema>
type PinnedSkill = z.output<typeof pinnedSkill>
type Option = ExpertCapabilities['skills'][number]
type Audience = Pick<CatalogPlugin, 'userIds'>
type Binding = { skillIds?: readonly string[]; pluginIds?: readonly string[] }

export type ExpertCapabilityRef = {
  kind: 'skill' | 'plugin'
  id: string
  version: string
  digest: string
  pluginId?: string
  platformVersion?: number
  commit?: string
  projectId?: string
  source?: 'mine' | 'market' | 'repository'
}

export interface ExpertCapabilityCatalog {
  list(actor: Actor, binding?: Binding): Promise<ExpertCapabilities>
  prepareValidation?(actor: Actor): Promise<(binding: Binding) => Promise<void>>
  resolve(actor: Actor, binding: Binding, expected?: readonly ExpertCapabilityRef[], projectId?: string): Promise<{
    refs: ExpertCapabilityRef[]
    instruction: string | null
  }>
}

function allowed(actor: Actor, entry: Audience) {
  return !entry.userIds || entry.userIds.includes(actor.userId)
}

function uniqueIds(items: readonly { id: string }[]) {
  return new Set(items.map(({ id }) => id)).size === items.length
}

// The operator configures a protected deployment directory. Reject symlinks within it and bound all reads.
async function readBounded(directory: string, path: string, maxBytes: number) {
  const file = join(directory, path)
  if (await realpath(file) !== file) throw unavailable()
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxBytes) throw unavailable()
    const bytes = Buffer.alloc(maxBytes + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) return bytes.subarray(0, offset)
      offset += bytesRead
    }
    throw unavailable()
  } finally {
    await handle.close()
  }
}

async function readPinned(directory: string, path: string, maxBytes: number, expected: string) {
  try {
    const bytes = await readBounded(directory, path, maxBytes)
    if (createHash('sha256').update(bytes).digest('hex') === expected) {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    }
  } catch {
    throw unavailable()
  }
  throw unavailable()
}

async function readCatalog(file: string): Promise<{ root: string; catalog: Catalog }> {
  try {
    const root = await realpath(dirname(file))
    const bytes = await readBounded(root, basename(file), maxCatalogBytes)
    const catalog = catalogSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
    if (!uniqueIds(catalog.skills) || !uniqueIds(catalog.plugins) || catalog.plugins.some((plugin) => !uniqueIds(plugin.skills))) {
      throw unavailable(503)
    }
    return { root, catalog }
  } catch {
    throw unavailable(503)
  }
}

export type LoadedSkill = { ref: ExpertCapabilityRef; guidance: string }

export type InstalledExpertPlugins = {
  owns(id: string): boolean
  list(actor: Actor, ids?: readonly string[]): Promise<Option[]>
  load(actor: Actor, id: string, projectId?: string): Promise<{ ref: ExpertCapabilityRef; skills: LoadedSkill[] }>
}

async function loadSkill(root: string, skill: PinnedSkill, pluginId?: string): Promise<LoadedSkill> {
  const markdown = await readPinned(root, skill.file, maxSkillBytes, skill.sha256)
  const header = /^---[ \t]*\r?\n([\s\S]+?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown)
  const metadata = header?.[1]
  const guidance = header && markdown.slice(header[0].length).trim()
  if (!metadata || !/^name:[ \t]*\S/m.test(metadata) || !/^description:[ \t]*\S/m.test(metadata)
    || !guidance || guidance.includes('\u0000')) throw unavailable()
  return {
    ref: { kind: 'skill', id: skill.id, version: skill.version, digest: skill.sha256, ...(pluginId ? { pluginId } : {}) },
    guidance,
  }
}

async function loadPlugin(root: string, plugin: CatalogPlugin) {
  const directory = join(root, plugin.directory)
  const path = join(plugin.directory, '.codex-plugin/plugin.json')
  const source = await readPinned(root, path, maxSkillBytes, plugin.manifestSha256)
  let manifest: z.output<typeof pluginManifestSchema>
  try {
    manifest = pluginManifestSchema.parse(JSON.parse(source))
  } catch {
    throw unavailable()
  }
  if (manifest.version !== plugin.version || plugin.skills.some((skill) => !skill.file.startsWith(`${manifest.skills}/`))) {
    throw unavailable()
  }
  const skills: LoadedSkill[] = []
  for (const skill of plugin.skills) skills.push(await loadSkill(directory, skill, plugin.id))
  const ref: ExpertCapabilityRef = { kind: 'plugin', id: plugin.id, version: plugin.version, digest: plugin.manifestSha256 }
  return { ref, skills }
}

async function availableOptions<T extends Audience & Option>(actor: Actor, entries: readonly T[], load: (entry: T) => Promise<unknown>) {
  const options: Option[] = []
  for (const entry of entries) {
    if (!allowed(actor, entry)) continue
    try {
      await load(entry)
      const { id, name, version } = entry
      options.push({ id, name, version })
    } catch (error) {
      if (!(error instanceof ServiceError) || error.code !== 'EXPERT_CAPABILITY_UNAVAILABLE') throw error
    }
  }
  return options
}

function select<T extends Audience & { id: string }>(actor: Actor, entries: readonly T[], ids: readonly string[]): T[] {
  return ids.map((id) => {
    const entry = entries.find((candidate) => candidate.id === id && allowed(actor, candidate))
    if (!entry) throw unavailable()
    return entry
  })
}

function didChange(refs: readonly ExpertCapabilityRef[], expected: readonly ExpertCapabilityRef[]) {
  return refs.length !== expected.length || refs.some((ref, index) => {
    const pinned = expected[index]
    return !pinned || ref.kind !== pinned.kind || ref.id !== pinned.id || ref.version !== pinned.version
      || ref.digest !== pinned.digest || ref.pluginId !== pinned.pluginId
      || ref.platformVersion !== pinned.platformVersion || ref.commit !== pinned.commit
      || ref.projectId !== pinned.projectId || ref.source !== pinned.source
  })
}

function skillGuidance(skills: readonly LoadedSkill[]) {
  const versions = new Map<string, ExpertCapabilityRef>()
  const unique = new Map<string, LoadedSkill>()
  for (const skill of skills) {
    const { id, version, digest } = skill.ref
    const existing = versions.get(id)
    if (existing && (existing.version !== version || existing.digest !== digest)) throw unavailable()
    versions.set(id, skill.ref)
    if (!unique.has(digest)) unique.set(digest, skill)
  }
  const guidance = [...unique.values()].map(({ ref, guidance }) => `技能 ${ref.id}（${ref.version}）\n${guidance}`).join('\n\n')
  if (guidance.length > maxGuidanceLength) throw unavailable()
  return guidance || null
}

export function withInstalledExpertPlugins(base: ExpertCapabilityCatalog, installed: InstalledExpertPlugins): ExpertCapabilityCatalog {
  const belongsToInstalled = (ref: ExpertCapabilityRef) => installed.owns(ref.pluginId ?? (ref.kind === 'plugin' ? ref.id : ''))
  return {
    async prepareValidation(actor) {
      // Expert mutations validate inside a write transaction. Capture the actor's grants before it opens.
      // Queued execution checks the installation and its exact bytes again.
      const grants = new Set((await installed.list(actor)).map(plugin => plugin.id))
      return async binding => {
        const pluginIds = binding.pluginIds ?? []
        if (pluginIds.some(id => installed.owns(id) && !grants.has(id))) {
          throw new ServiceError('EXPERT_PLUGIN_INSTALLATION_UNAVAILABLE', 422)
        }
        await base.resolve(actor, { ...binding, pluginIds: pluginIds.filter(id => !installed.owns(id)) })
      }
    },
    async list(actor, binding) {
      const [existing, plugins] = await Promise.all([
        base.list(actor, binding && { ...binding, pluginIds: (binding.pluginIds ?? []).filter(id => !installed.owns(id)) }),
        installed.list(actor, binding?.pluginIds?.filter(id => installed.owns(id)) ?? (binding ? [] : undefined)),
      ])
      return { skills: existing.skills, plugins: [...existing.plugins.filter(plugin => !installed.owns(plugin.id)), ...plugins] }
    },
    async resolve(actor, binding, expected, projectId) {
      const pluginIds = binding.pluginIds ?? []
      const managed = [...new Set(pluginIds.filter(id => installed.owns(id)))]
      if (!managed.length) return base.resolve(actor, binding, expected, projectId)
      const existing = await base.resolve(actor, { ...binding, pluginIds: pluginIds.filter(id => !installed.owns(id)) },
        expected?.filter(ref => !belongsToInstalled(ref)), projectId)
      const refs = [...existing.refs]
      const standaloneDigests = new Set(existing.refs.filter(ref => ref.kind === 'skill').map(ref => ref.digest))
      const skills: LoadedSkill[] = []
      for (const id of managed) {
        const plugin = await installed.load(actor, id, projectId)
        refs.push(plugin.ref, ...plugin.skills.map(skill => skill.ref))
        skills.push(...plugin.skills.filter(skill => !standaloneDigests.has(skill.ref.digest)))
      }
      if (refs.filter(ref => ref.kind === 'skill').length > maxSkillsPerExpert || (expected && didChange(refs, expected))) throw unavailable()
      const instruction = [existing.instruction, skillGuidance(skills)].filter(Boolean).join('\n\n')
      if (instruction.length > maxGuidanceLength) throw unavailable()
      return { refs, instruction: instruction || null }
    },
  }
}

export function createExpertCapabilityCatalog(file?: string): ExpertCapabilityCatalog {
  const path = file === undefined ? undefined : resolve(file)
  return {
    async list(actor, binding) {
      if (path === undefined) return { skills: [], plugins: [] }
      const { root, catalog } = await readCatalog(path)
      const skillIds = binding && new Set(binding.skillIds)
      const pluginIds = binding && new Set(binding.pluginIds)
      const catalogSkills = skillIds ? catalog.skills.filter(({ id }) => skillIds.has(id)) : catalog.skills
      const catalogPlugins = pluginIds ? catalog.plugins.filter(({ id }) => pluginIds.has(id)) : catalog.plugins
      const [skills, plugins] = await Promise.all([
        availableOptions(actor, catalogSkills, (skill: CatalogSkill) => loadSkill(root, skill)),
        availableOptions(actor, catalogPlugins, (plugin: CatalogPlugin) => loadPlugin(root, plugin)),
      ])
      return { skills, plugins }
    },
    async resolve(actor, { skillIds = [], pluginIds = [] }, expected) {
      if (!skillIds.length && !pluginIds.length) {
        if (expected?.length) throw unavailable()
        return { refs: [], instruction: null }
      }
      if (path === undefined) throw unavailable()
      const { root, catalog } = await readCatalog(path)
      const standalone = select(actor, catalog.skills, [...new Set(skillIds)])
      const plugins = select(actor, catalog.plugins, [...new Set(pluginIds)])
      if (standalone.length + plugins.reduce((size, plugin) => size + plugin.skills.length, 0) > maxSkillsPerExpert) throw unavailable()
      const skills: LoadedSkill[] = []
      const refs: ExpertCapabilityRef[] = []
      for (const entry of standalone) {
        const skill = await loadSkill(root, entry)
        skills.push(skill)
        refs.push(skill.ref)
      }
      for (const entry of plugins) {
        const plugin = await loadPlugin(root, entry)
        skills.push(...plugin.skills)
        refs.push(plugin.ref, ...plugin.skills.map(({ ref }) => ref))
      }
      if (expected && didChange(refs, expected)) throw unavailable()
      return { refs, instruction: skillGuidance(skills) }
    },
  }
}
