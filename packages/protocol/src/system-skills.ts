import { z } from 'zod'
import { managedSkillCommitSchema, managedSkillIdSchema, managedSkillVersionNumberSchema } from './managed-skills.js'
import { marketItemIdSchema, marketSkillCodeSchema, marketSourceCodeSchema } from './market.js'
import { bigintIdSchema, timestamp } from './primitives.js'

const label = (max: number) => z.string().min(1).max(max).refine(value => !value.includes('\0'))
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const candidate = z.strictObject({
  packageVersion: label(64).optional(), packageDigest: digest.optional(),
  pluginSkills: z.array(z.strictObject({ id: managedSkillIdSchema, path: label(192) })).max(16).optional(),
  itemId: marketItemIdSchema, sourceCode: marketSourceCodeSchema, sourceName: label(80),
  sourceType: z.enum(['official', 'repository']), title: label(80), summary: label(500),
  version: managedSkillVersionNumberSchema, commit: managedSkillCommitSchema,
})
function completePackage(value: z.infer<typeof candidate>) {
  const plugin = value.packageVersion !== undefined
  return plugin === (value.packageDigest !== undefined) && plugin === (value.pluginSkills !== undefined)
}
export const systemSkillCandidateSchema = candidate.refine(completePackage)
export type SystemSkillCandidate = z.infer<typeof systemSkillCandidateSchema>

const metadata = candidate.extend({
  // Unmarked installs still live under their original numeric market item ID.
  pathLayout: z.literal('source').optional(),
  // Older external system plugins were never projected to the official repository.
  installedRepository: z.literal('official').optional(),
  installedByUserId: label(128).optional(),
  revision: z.uuid(), skillId: bigintIdSchema.optional(), pluginId: bigintIdSchema.optional(), contentHash: digest,
}).refine(completePackage)

export const systemSkillMetadataSchema = metadata.refine(pin => !pin.packageVersion && !pin.pluginId
  && (pin.sourceType === 'official') === (pin.skillId !== undefined))
export const systemPluginMetadataSchema = metadata.refine(pin => !!pin.packageVersion && !pin.skillId
  && pin.pathLayout === 'source' && (pin.sourceType === 'official') === (pin.pluginId !== undefined))
export function systemPackageMetadata(kind: 'skill' | 'plugin') {
  return kind === 'plugin' ? systemPluginMetadataSchema : systemSkillMetadataSchema
}
export type SystemSkillMetadata = z.infer<typeof metadata>

export const systemSkillPinSchema = candidate.extend({
  revision: z.uuid(), installedAt: timestamp, installedBy: z.string(),
}).refine(completePackage)
export type SystemSkillPin = z.infer<typeof systemSkillPinSchema>
export const adminSystemSkillSchema = z.strictObject({
  skillCode: marketSkillCodeSchema, installed: systemSkillPinSchema.nullable(),
  candidate: systemSkillCandidateSchema.nullable(),
})
export type AdminSystemSkill = z.infer<typeof adminSystemSkillSchema>
export const adminSystemSkillPageSchema = z.strictObject({
  items: z.array(adminSystemSkillSchema), total: z.int().nonnegative(),
})
export type AdminSystemSkillPage = z.infer<typeof adminSystemSkillPageSchema>

export const systemSkillPutSchema = z.strictObject({
  skillCode: marketSkillCodeSchema, candidate: systemSkillCandidateSchema, expectedRevision: z.uuid().nullable(),
})
export const systemSkillDeleteSchema = z.strictObject({ skillCode: marketSkillCodeSchema, expectedRevision: z.uuid() })
export type SystemSkillPut = z.infer<typeof systemSkillPutSchema>
export type SystemSkillDelete = z.infer<typeof systemSkillDeleteSchema>
export const systemSkillChangeResultSchema = z.strictObject({ ok: z.literal(true) })
