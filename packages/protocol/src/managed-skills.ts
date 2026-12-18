import { z } from 'zod'
import { directoryIcons } from './directory-icons.js'
import { marketItemIdSchema, marketCategorySchema, marketItemSchema, marketSkillCodeSchema, marketSourceCodeSchema } from './market.js'
import { bigintIdSchema, idSchema, projectIdSchema, reservedDirectoryName, timestamp } from './primitives.js'

export const managedSkillSourceCode = 'ai-coding-skills'
export const managedPluginSourceCode = 'ai-coding-plugins'
// Existing skills and plugins retain the original identifier format.
export const managedSkillIdSchema = z.string()
  .min(1, '请输入代号。').max(64, '代号最多可使用 64 个字符。')
  .regex(/^[a-z0-9-]+$/, '代号只能包含小写英文字母、数字和短横线。')
  .refine(value => !value.startsWith('-') && !value.endsWith('-') && !value.includes('--'),
    '短横线只能出现在字母或数字之间，且不能连续。')

export const newManagedSkillIdSchema = managedSkillIdSchema
  .regex(/^[a-z]/, '技能代号须以小写英文字母开头。')
  .refine(value => !reservedDirectoryName.test(value), '该代号是系统保留的目录名，请更换。')

export function hasSkillInstructions(body: string) {
  return body.split('\n').some(line => /[\p{L}\p{N}]/u.test(line) && !/^\s*#/.test(line))
}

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

const managedPackageSchema = z.strictObject({ id: managedSkillIdSchema, ...metadata })
export const managedPluginCreateSchema = managedPackageSchema.extend({ id: newManagedSkillIdSchema })
export const managedSkillCreateSchema = managedPackageSchema.extend({ id: newManagedSkillIdSchema })
export const managedSkillUpdateSchema = z.strictObject(metadata)
// Only the author workspace exposes the permanent identity of a reusable skill code.
export const managedSkillWorkIdSchema = bigintIdSchema
export const managedSkillSchema = managedPackageSchema.extend({
  authorName: z.string().optional(), workId: managedSkillWorkIdSchema.optional(), deleting: z.literal(true).optional(),
})
export const managedSkillIdResponseSchema = z.object({ id: managedSkillIdSchema })
export const managedSkillListSchema = z.object({ items: z.array(managedSkillSchema) })

export const managedSkillApprovalSchema = z.strictObject({
  commit: managedSkillCommitSchema,
})
const packageMetadata = {
  packageVersion: z.string().optional(),
  packageDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}
export const managedSkillVersionSchema = managedSkillApprovalSchema.extend({
  ...metadata, ...packageMetadata, version: managedSkillVersionNumberSchema, createdAt: timestamp,
  firstInstalledAt: timestamp.optional(),
})
export const skillMarketCategoryIdSchema = z.string().max(128).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
export const skillMarketCategoriesSchema = z.object({
  items: z.array(z.object({ id: skillMarketCategoryIdSchema, name: marketCategorySchema })),
})
export const managedSkillPublishSchema = z.strictObject({
  version: managedSkillVersionNumberSchema, categoryId: skillMarketCategoryIdSchema, requestId: idSchema,
})
export const publicationOperationSchema = z.object({
  ...managedSkillPublishSchema.shape,
  status: z.enum(['pending', 'running', 'git_completed', 'completed', 'failed', 'superseded', 'cancelled']),
  attemptCount: z.int().nonnegative(),
  nextAttemptAt: timestamp.nullable(),
  lastError: z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/).nullable(),
})
export type PublicationOperation = z.infer<typeof publicationOperationSchema>

export const managedSkillPublicationSchema = z.object({
  ...packageMetadata,
  version: managedSkillVersionNumberSchema,
  commit: managedSkillCommitSchema,
  category: marketCategorySchema,
  categoryId: skillMarketCategoryIdSchema.optional(),
  status: z.enum(['published', 'unlisted']),
  publishedAt: timestamp,
})
export const managedPackageVersionInstallSchema = z.strictObject({
  version: managedSkillVersionNumberSchema,
  source: z.enum(['mine', 'market']),
})
export const managedSkillUninstallSchema = z.strictObject({
  expectedSource: managedPackageVersionInstallSchema.shape.source,
  expectedCommit: managedSkillCommitSchema,
})
export type ManagedSkillUninstallInput = z.infer<typeof managedSkillUninstallSchema>
export const skillReplacementTokenSchema = z.string().regex(/^[a-f0-9]{64}$/)
const replacementSource = z.enum(['mine', 'market', 'repository'])
const replacementSourceInfo = z.strictObject({
  sourceName: z.string().min(1).max(80), sourceCode: marketSourceCodeSchema,
}).nullable()
export const skillReplacementSchema = z.strictObject({
  skillCode: marketSkillCodeSchema,
  project: z.strictObject({ id: projectIdSchema, name: z.string().min(1).max(80) }).nullable(),
  currentSource: replacementSource, currentSourceInfo: replacementSourceInfo,
  currentVersion: managedSkillVersionNumberSchema.nullable(),
  targetSource: replacementSource, targetSourceInfo: replacementSourceInfo,
  targetVersion: managedSkillVersionNumberSchema,
  replacementToken: skillReplacementTokenSchema,
})
export type SkillReplacement = z.infer<typeof skillReplacementSchema>
const replacementOptions = z.strictObject({ replacementToken: skillReplacementTokenSchema.optional() })
export const repositorySkillInstallSchema = replacementOptions.extend({ expectedVersion: managedSkillVersionNumberSchema.optional() })
export const adminSkillInstallationScopeSchema = z.enum(['user', 'project'])
export const adminSkillInstallationSourceSchema = skillReplacementSchema.shape.currentSource
const adminInstallation = z.strictObject({
  id: bigintIdSchema, skillCode: marketSkillCodeSchema, name: z.string().min(1),
  owner: z.strictObject({ username: z.string(), displayName: z.string() }),
  source: adminSkillInstallationSourceSchema, sourceName: z.string().nullable(),
  version: managedSkillVersionNumberSchema, installedAt: timestamp,
  packageVersion: z.string().min(1).max(64).optional(), skillCount: z.int().nonnegative().optional(),
})
export const adminSkillInstallationSchema = z.discriminatedUnion('scope', [
  adminInstallation.extend({ scope: z.literal('user'), project: z.null() }),
  adminInstallation.extend({ scope: z.literal('project'), project: z.strictObject({ id: projectIdSchema, name: z.string() }) }),
])
export const adminSkillInstallationsSchema = z.strictObject({ items: z.array(adminSkillInstallationSchema), total: z.int().nonnegative() })
export type AdminSkillInstallation = z.infer<typeof adminSkillInstallationSchema>

const effectiveScope = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('user') }),
  z.object({ scope: z.literal('project'), projectId: projectIdSchema }),
])
const effectivePin = z.discriminatedUnion('source', [
  z.object({ source: z.enum(['mine', 'market']), version: managedSkillVersionNumberSchema,
    skillCode: managedSkillIdSchema, commit: managedSkillCommitSchema }),
  z.object({ source: z.literal('repository'), itemId: marketItemIdSchema, version: managedSkillVersionNumberSchema,
    skillCode: skillReplacementSchema.shape.skillCode, commit: managedSkillCommitSchema }),
])
export const effectiveSkillInstallationsSchema = z.object({
  items: z.array(z.union([
    z.strictObject({ scope: z.literal('system'), source: z.literal('system'), skillCode: marketSkillCodeSchema, revision: z.uuid().optional() }),
    z.intersection(effectiveScope, effectivePin),
  ])),
})

export const managedSkillInstallSchema = z.union([
  managedPackageVersionInstallSchema.extend(replacementOptions.shape),
  replacementOptions.extend({ source: z.literal('mine'), approval: managedSkillApprovalSchema }),
])
export const managedSkillInstallationSchema = managedPackageVersionInstallSchema.extend({
  pluginSkills: z.array(z.object({ id: z.string(), path: z.string() })).optional(),
  ...packageMetadata, projectId: projectIdSchema.optional(), skill: managedSkillSchema, commit: managedSkillCommitSchema, installedAt: timestamp,
})
export const managedSkillInstallationsSchema = z.object({ items: z.array(managedSkillInstallationSchema) })
export const projectSkillInstallationSchema = managedSkillInstallationSchema.extend({ projectId: projectIdSchema, projectName: z.string() })
export const projectSkillInstallationsSchema = z.object({ items: z.array(projectSkillInstallationSchema) })
export const systemSkillInstallationSchema = z.strictObject({
  scope: z.literal('system'), source: z.literal('system'),
  skill: managedSkillSchema.pick({ name: true, summary: true }).extend({ id: marketSkillCodeSchema }), installedAt: timestamp,
  revision: z.uuid().optional(), sourceName: z.string().optional(), version: managedSkillVersionNumberSchema.optional(),
  packageVersion: packageMetadata.packageVersion, pluginSkills: managedSkillInstallationSchema.shape.pluginSkills,
})
export const systemSkillInstallationsSchema = z.object({ items: z.array(systemSkillInstallationSchema) })
export const managedSkillMarketItemSchema = z.object({
  skill: managedSkillSchema,
  publication: managedSkillPublicationSchema,
  installation: managedSkillInstallationSchema.nullable(),
})
export const skillMarketItemSchema = z.discriminatedUnion('sourceType', [
  z.object({ sourceType: z.literal('repository'), item: marketItemSchema }),
  z.object({ sourceType: z.literal('official'), id: marketItemIdSchema, sourceCode: marketSourceCodeSchema,
    sourceName: z.string(), item: managedSkillMarketItemSchema }),
])
export const skillMarketItemsSchema = z.object({
  items: z.array(skillMarketItemSchema), categories: z.array(marketCategorySchema), nextCursor: z.string().nullable(),
})
export type SkillMarketItem = z.infer<typeof skillMarketItemSchema>
export type SkillMarketItems = z.infer<typeof skillMarketItemsSchema>

export const managedSkillDetailSchema = z.object({
  usage: z.strictObject({ users: z.int().nonnegative(), projects: z.int().nonnegative(), pending: z.boolean() }).optional(),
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
const sourceFile = z.strictObject({ path, content: encodedFile, executable: z.boolean().optional() })
const files = {
  directories: z.array(path).max(220),
  files: z.array(sourceFile).max(220),
}

export const repositorySkillMaxEntries = 1024
const previewCompatibility = { executable: z.boolean().optional(), compatibilityReason: z.string().optional() }
export const repositorySkillSourcesSchema = z.strictObject({
  ...previewCompatibility,
  commit: managedSkillCommitSchema,
  directories: z.array(path).max(repositorySkillMaxEntries),
  files: z.array(sourceFile).max(repositorySkillMaxEntries),
}).refine(snapshot => snapshot.directories.length + snapshot.files.length <= repositorySkillMaxEntries)
export const managedSkillSourcesSchema = z.strictObject({ commit: managedSkillCommitSchema.nullable(), ...files, ...previewCompatibility })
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
export type ProjectSkillInstallation = z.infer<typeof projectSkillInstallationSchema>
export type SystemSkillInstallation = z.infer<typeof systemSkillInstallationSchema>
export type ManagedSkillMarketItem = z.infer<typeof managedSkillMarketItemSchema>
export type ManagedSkillDetail = z.infer<typeof managedSkillDetailSchema>
export type ManagedSkillCatalog = z.infer<typeof managedSkillCatalogSchema>
export type ManagedSkillSources = z.infer<typeof managedSkillSourcesSchema>
export type ManagedSkillSaveSourcesInput = z.infer<typeof managedSkillSaveSourcesSchema>
export type ManagedSkillSourcesView = z.infer<typeof managedSkillSourcesViewSchema>
