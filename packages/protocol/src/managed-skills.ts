import { z } from 'zod'
import { directoryIcons } from './directory-icons.js'
import { marketCategorySchema } from './market.js'
import { idSchema, timestamp } from './primitives.js'

export const managedSkillSourceCode = 'ai-coding-skills'
export const managedPluginSourceCode = 'ai-coding-plugins'
export const managedSkillIdSchema = z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
export const managedSkillCommitSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
export const managedSkillVersionNumberSchema = z.number().int().min(1).max(2_147_483_647)
export const managedSkillFileBytes = 1024 * 1024
export const managedSkillSourceBytes = 8 * managedSkillFileBytes
export const managedSkillJsonBytes = Math.ceil(managedSkillSourceBytes / 3) * 4 + 512 * 1024

const textField = (max: number) => z.string().trim().min(1).max(max).refine(value => !value.includes('\0'))
const metadata = {
  name: textField(80),
  summary: textField(500),
  icon: z.enum(directoryIcons).optional(),
}

export const managedSkillCreateSchema = z.strictObject({ id: managedSkillIdSchema, ...metadata })
export const managedSkillUpdateSchema = z.strictObject(metadata)
export const managedSkillSchema = managedSkillCreateSchema.extend({ authorName: z.string().optional() })
export const managedSkillIdResponseSchema = z.object({ id: managedSkillIdSchema })
export const managedSkillListSchema = z.object({ items: z.array(managedSkillSchema) })

export const managedSkillApprovalSchema = z.strictObject({
  commit: managedSkillCommitSchema,
  scenario: textField(1000),
  result: textField(1000),
})
const packageMetadata = {
  packageVersion: z.string().optional(),
  packageDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}
export const managedSkillVersionSchema = managedSkillApprovalSchema.extend({
  ...metadata, ...packageMetadata, version: managedSkillVersionNumberSchema, createdAt: timestamp,
})
export const managedPackageVersionPublishSchema = z.strictObject({
  version: managedSkillVersionNumberSchema, category: marketCategorySchema, requestId: idSchema,
})
export const managedSkillPublishSchema = z.union([managedPackageVersionPublishSchema,
  managedPackageVersionPublishSchema.omit({ version: true }).extend({ approval: managedSkillApprovalSchema })])
export const managedSkillPublicationSchema = z.object({
  ...packageMetadata,
  version: managedSkillVersionNumberSchema,
  commit: managedSkillCommitSchema,
  category: marketCategorySchema,
  status: z.enum(['published', 'unlisted']),
  publishedAt: timestamp,
})
export const managedPackageVersionInstallSchema = z.strictObject({
  version: managedSkillVersionNumberSchema,
  source: z.enum(['mine', 'market']),
})
export const managedSkillInstallSchema = z.union([managedPackageVersionInstallSchema,
  z.strictObject({ source: z.literal('mine'), approval: managedSkillApprovalSchema })])
export const managedSkillInstallationSchema = managedPackageVersionInstallSchema.extend({
  ...packageMetadata, skill: managedSkillSchema, commit: managedSkillCommitSchema, installedAt: timestamp,
})
export const managedSkillInstallationsSchema = z.object({ items: z.array(managedSkillInstallationSchema) })
export const managedSkillMarketItemSchema = z.object({
  skill: managedSkillSchema,
  publication: managedSkillPublicationSchema,
  installation: managedSkillInstallationSchema.nullable(),
})
export const managedSkillDetailSchema = z.object({
  skill: managedSkillSchema,
  versions: z.array(managedSkillVersionSchema),
  published: managedSkillPublicationSchema.nullable(),
  installation: managedSkillInstallationSchema.nullable(),
})
export const managedSkillCatalogSchema = z.object({
  items: z.array(managedSkillMarketItemSchema),
  categories: z.array(marketCategorySchema),
  nextCursor: z.string().nullable(),
  available: z.boolean().optional(),
})

const path = z.string().min(1).max(192)
const encodedFile = z.string().max(Math.ceil(managedSkillFileBytes / 3) * 4)
  .refine(value => value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value))
const files = {
  directories: z.array(path).max(220),
  files: z.array(z.strictObject({ path, content: encodedFile, executable: z.boolean().optional() })).max(220),
}

export const managedSkillSourcesSchema = z.strictObject({ commit: managedSkillCommitSchema.nullable(), ...files })
export const managedSkillSaveSourcesSchema = z.strictObject({
  baseCommit: managedSkillCommitSchema.nullable(), ...files, operation: z.enum(['import', 'initialize']).optional(),
  renameFrom: managedSkillIdSchema.optional(),
}).refine(value => value.renameFrom === undefined || value.operation === 'import')
export const managedSkillSourcesViewSchema = z.enum(['draft', 'version', 'market', 'installed'])

export type ManagedSkill = z.infer<typeof managedSkillSchema>
export type ManagedSkillCreateInput = z.infer<typeof managedSkillCreateSchema>
export type ManagedSkillUpdateInput = z.infer<typeof managedSkillUpdateSchema>
export type ManagedSkillApprovalInput = z.infer<typeof managedSkillApprovalSchema>
export type ManagedSkillVersion = z.infer<typeof managedSkillVersionSchema>
export type ManagedSkillPublishInput = z.infer<typeof managedSkillPublishSchema>
export type ManagedSkillPublication = z.infer<typeof managedSkillPublicationSchema>
export type ManagedSkillInstallInput = z.infer<typeof managedSkillInstallSchema>
export type ManagedSkillInstallation = z.infer<typeof managedSkillInstallationSchema>
export type ManagedSkillMarketItem = z.infer<typeof managedSkillMarketItemSchema>
export type ManagedSkillDetail = z.infer<typeof managedSkillDetailSchema>
export type ManagedSkillCatalog = z.infer<typeof managedSkillCatalogSchema>
export type ManagedSkillSources = z.infer<typeof managedSkillSourcesSchema>
export type ManagedSkillSaveSourcesInput = z.infer<typeof managedSkillSaveSourcesSchema>
export type ManagedSkillSourcesView = z.infer<typeof managedSkillSourcesViewSchema>
