import { z } from 'zod'
import { managedSkillCommitSchema, managedSkillVersionNumberSchema } from './managed-skills.js'
import { marketItemIdSchema, marketSkillCodeSchema, marketSourceCodeSchema } from './market.js'
import { bigintIdSchema, timestamp } from './primitives.js'

const label = (max: number) => z.string().min(1).max(max).refine(value => !value.includes('\0'))
export const systemSkillCandidateSchema = z.strictObject({
  itemId: marketItemIdSchema, sourceCode: marketSourceCodeSchema, sourceName: label(80),
  sourceType: z.enum(['official', 'repository']), title: label(80), summary: label(500),
  version: managedSkillVersionNumberSchema, commit: managedSkillCommitSchema,
})
export type SystemSkillCandidate = z.infer<typeof systemSkillCandidateSchema>

export const systemSkillMetadataSchema = systemSkillCandidateSchema.extend({
  revision: z.uuid(), skillId: bigintIdSchema.optional(), contentHash: z.string().regex(/^[a-f0-9]{64}$/),
}).refine(pin => (pin.sourceType === 'official') === (pin.skillId !== undefined))
export type SystemSkillMetadata = z.infer<typeof systemSkillMetadataSchema>

export const systemSkillPinSchema = systemSkillCandidateSchema.extend({
  revision: z.uuid(), installedAt: timestamp, installedBy: z.string(),
})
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
