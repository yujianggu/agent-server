import { createHash } from 'node:crypto'
import { inspectPluginStructure, pluginConfigPaths, pluginPathErrors } from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'
import type { GitSkillFiles } from '../managed-skills/git-repository.js'
import { validateManagedSkillSource } from '../managed-skills/validate-source.js'

const manifestPath = '.codex-plugin/plugin.json'
const maxInstructionBytes = 16 * 1024

function invalidPackage(): never {
  throw new ServiceError('PLUGIN_PACKAGE_INVALID', 422)
}

export function checkPluginFiles(source: GitSkillFiles) {
  if (pluginPathErrors(source.files.map(file => file.path), source.directories).length) invalidPackage()
}

function readManifest(source: GitSkillFiles) {
  const entry = source.files.find(file => file.path === manifestPath)
  if (!entry || entry.content.length > Math.ceil(maxInstructionBytes / 3) * 4) invalidPackage()
  const bytes = Buffer.from(entry.content, 'base64')
  if (bytes.length > maxInstructionBytes) invalidPackage()
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch { invalidPackage() }
}

export function inspectPluginFiles(source: GitSkillFiles, manifestText = readManifest(source)) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const configs = pluginConfigPaths(manifestText).map(path => {
    const file = source.files.find(item => item.path === path)
    if (!file) return [path, undefined] as const
    try { return [path, decoder.decode(Buffer.from(file.content, 'base64'))] as const }
    catch { return [path, undefined] as const }
  })
  return inspectPluginStructure(source.files.map(file => file.path), manifestText, Object.fromEntries(configs))
}

function validateSkill(source: GitSkillFiles, skill: { id: string; path: string }, ready: boolean) {
  const prefix = skill.path.slice(0, -'SKILL.md'.length)
  const files = source.files.filter(file => file.path.startsWith(prefix))
    .map(file => ({ ...file, path: file.path.slice(prefix.length) }))
  const directories = source.directories.filter(path => path.startsWith(prefix)).map(path => path.slice(prefix.length))
  const entry = files.find(file => file.path === 'SKILL.md')
  if (!entry) invalidPackage()
  const bytes = Buffer.from(entry.content, 'base64')
  if (bytes.length > maxInstructionBytes) invalidPackage()
  try {
    const body = validateManagedSkillSource(skill.id, { files, directories }, ready)
    return { id: skill.id, body, digest: createHash('sha256').update(bytes).digest('hex') }
  } catch (error) {
    if (error instanceof ServiceError && error.code === 'SKILL_REFERENCE_INVALID') {
      throw new ServiceError('PLUGIN_REFERENCE_UNAVAILABLE', 422)
    }
    throw error
  }
}

export function validateManagedPlugin(id: string, source: GitSkillFiles, ready: boolean) {
  checkPluginFiles(source)
  const structure = inspectPluginFiles(source)
  if (structure.errors.length) invalidPackage()
  if (structure.name !== id) throw new ServiceError('PLUGIN_MANIFEST_NAME_MISMATCH', 422)
  if (ready && !structure.executable) invalidPackage()
  // Preserve all files and modes in the snapshot. Only skill entries supply expert instructions.
  const skills = structure.executable ? structure.skills.map(skill => validateSkill(source, skill, ready)) : []
  const files = source.files.map(({ path, content, executable }) => executable ? [path, content, true] as const : [path, content] as const)
    .sort(([left], [right]) => left < right ? -1 : left === right ? 0 : 1)
  const packageDigest = createHash('sha256').update(JSON.stringify([[...source.directories].sort(), files])).digest('hex')
  return { packageVersion: structure.version, packageDigest, pluginSkills: structure.skills, skills }
}
