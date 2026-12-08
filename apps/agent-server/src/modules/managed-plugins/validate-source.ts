import { createHash } from 'node:crypto'
import { managedSkillIdSchema } from '@agent-server/protocol'
import { z } from 'zod'
import { ServiceError } from '../../service-error.js'
import type { GitSkillFiles } from '../managed-skills/git-repository.js'
import { validateManagedSkillSource } from '../managed-skills/validate-source.js'

const manifestPath = '.codex-plugin/plugin.json'
const maxInstructionBytes = 16 * 1024
const maxSkills = 16
const docAsset = /^(?:(?:readme|license|notice)(?:\.(?:md|txt))?|[^.][^/]*\.(?:md|txt|json|yaml|yml|csv|png|jpg|jpeg|gif|webp))$/i
const manifestSchema = z.strictObject({
  name: managedSkillIdSchema,
  version: z.string().max(64).regex(/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/),
  skills: z.enum(['./skills/', './skills', 'skills/', 'skills']),
  description: z.string().max(500).optional(),
})

function invalidPackage(): never {
  throw new ServiceError('PLUGIN_PACKAGE_INVALID', 422)
}

function allowedPath(path: string, directory: boolean) {
  if (path === manifestPath) return !directory
  if (path === '.codex-plugin') return directory
  const parts = path.split('/')
  if (parts.some(part => !part || part.startsWith('.') || /[\\:\p{Cc}\p{Cf}]/u.test(part)
    || /^(?:hooks|scripts|git~1)$/i.test(part))) return false
  if (parts[0] === 'skills') {
    if (parts.length === 1) return directory
    if (!managedSkillIdSchema.safeParse(parts[1]).success) return false
    return directory || (parts.length >= 3 && docAsset.test(parts.at(-1)!))
  }
  if (parts[0] === 'assets') return directory || (parts.length >= 2 && docAsset.test(parts.at(-1)!))
  return !directory && parts.length === 1 && /^(?:readme|license|notice)(?:\.(?:md|txt))?$/i.test(path)
}

export function checkPluginFiles(source: GitSkillFiles) {
  if (source.directories.some(path => !allowedPath(path, true))
    || source.files.some(file => file.executable || !allowedPath(file.path, false))) invalidPackage()
}

function parseManifest(id: string, source: GitSkillFiles) {
  const entry = source.files.find(file => file.path === manifestPath)
  if (!entry || entry.content.length > Math.ceil(maxInstructionBytes / 3) * 4) invalidPackage()
  let data: unknown
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(entry.content, 'base64')))
  } catch { invalidPackage() }
  const result = manifestSchema.safeParse(data)
  if (!result.success) invalidPackage()
  if (result.data.name !== id) throw new ServiceError('PLUGIN_MANIFEST_NAME_MISMATCH', 422)
  return result.data
}

export function validateManagedPlugin(id: string, source: GitSkillFiles, ready: boolean) {
  checkPluginFiles(source)
  const manifest = parseManifest(id, source)
  const ids = new Set([...source.files.map(file => file.path), ...source.directories]
    .filter(path => path.startsWith('skills/')).map(path => path.split('/')[1]!))
  if ((ready && !ids.size) || ids.size > maxSkills) invalidPackage()
  const skills = [...ids].sort().map(skillId => {
    const prefix = `skills/${skillId}/`
    const entry = source.files.find(file => file.path === `${prefix}SKILL.md`)
    if (!entry || Buffer.from(entry.content, 'base64').byteLength > maxInstructionBytes) invalidPackage()
    let body: string
    try {
      body = validateManagedSkillSource(skillId, { files: [{ ...entry, path: 'SKILL.md' }], directories: [] }, ready)
    } catch (error) {
      if (error instanceof ServiceError && error.code === 'SKILL_REFERENCE_INVALID') throw new ServiceError('PLUGIN_REFERENCE_UNAVAILABLE', 422)
      throw error
    }
    return { id: skillId, body, digest: createHash('sha256').update(Buffer.from(entry.content, 'base64')).digest('hex') }
  })
  const files = source.files.map(({ path, content }) => [path, content] as const)
    .sort(([left], [right]) => left < right ? -1 : left === right ? 0 : 1)
  const packageDigest = createHash('sha256').update(JSON.stringify([[...source.directories].sort(), files])).digest('hex')
  return { packageVersion: manifest.version, packageDigest, skills }
}
