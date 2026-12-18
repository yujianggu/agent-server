import { z } from 'zod'
import { bigintIdSchema, idSchema, projectIdSchema, timestamp } from './primitives.js'

export const marketItemIdSchema = bigintIdSchema
export const marketItemReferenceSchema = marketItemIdSchema.or(idSchema)
export const marketItemIdResponseSchema = z.object({ id: marketItemReferenceSchema })

const invalidText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u
const controls = /[\p{Cc}\p{Cs}]/u
const text = (limit: number) => z.string().trim().min(1).max(limit).refine(value => !invalidText.test(value))
const singleLine = (limit: number) => text(limit).refine(value => !controls.test(value))

function httpsUrl(limit: number) {
  return z.string().trim().max(limit).pipe(z.url({ protocol: /^https$/ })).refine(value => {
    if (controls.test(value) || value.includes('\\') || !/^https:\/\//i.test(value)) return false
    const url = new URL(value)
    return !url.username && !url.password
  })
}

const repositoryUrl = httpsUrl(1024).refine(value => !/[?#]/.test(value))
const gitRef = singleLine(255).refine(value => !/[\s~^:?*[\\]/u.test(value)
  && !value.includes('..') && !value.includes('@{') && value !== '@' && !value.endsWith('.')
  && value.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock')))
const repoPath = z.string().max(1024).refine(value => {
  if (value === '') return true
  return !controls.test(value) && !value.includes('\\') && new TextEncoder().encode(value).length <= 1024
    && value.split('/').every(part => part && part !== '.' && part !== '..')
})

export const marketKindSchema = z.enum(['plugin', 'skill'])
export const marketSkillCodeSchema = z.string().min(1).max(255).refine(value => !!value.trim() && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value))
export const officialMarketSourceNames = { skill: '官方技能', plugin: '官方插件' } as const
export const marketSourceCodeSchema = z.string().min(1).max(64).regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
export const marketItemStatusSchema = z.enum(['draft', 'published', 'unlisted'])
export const marketCategorySchema = singleLine(64)

const scanRoot = repoPath.refine(path => !path.split('/').some(part => /^(?:\.git|git~1)\.*$/i.test(part))).optional()

const sourceFields = {
  kind: marketKindSchema,
  name: singleLine(80),
  skillsRoot: scanRoot,
  pluginsRoot: scanRoot,
  gitProvider: z.enum(['github', 'gitlab']),
  repoUrl: repositoryUrl,
  defaultBranch: gitRef,
  enabled: z.boolean(),
  sortOrder: z.int().min(0).max(2_147_483_647),
}

const credentialPart = (max: number) => z.string().min(1).max(max).regex(/^[^\s\p{Cc}\p{Cf}\p{Cs}]+$/u)
export const marketGitCredentialSchema = z.strictObject({
  username: credentialPart(256).refine(value => !value.includes(':')),
  token: credentialPart(4096),
})
export type MarketGitCredential = z.infer<typeof marketGitCredentialSchema>

export const marketSourceConnectionSchema = z.strictObject({
  gitProvider: sourceFields.gitProvider,
  repoUrl: sourceFields.repoUrl,
  kind: marketKindSchema,
  sourceType: z.enum(['official', 'repository']),
  sourceCode: marketSourceCodeSchema.optional(),
  defaultBranch: gitRef.optional(),
  credential: marketGitCredentialSchema.optional(),
  check: z.enum(['read', 'write']),
}).refine(input => input.sourceType === 'official'
  ? !input.defaultBranch && !!(input.credential || input.sourceCode)
  : input.check === 'read' && !input.credential)
export const marketSourceConnectionResultSchema = z.strictObject({
  reachable: z.literal(true),
  writable: z.literal(true).optional(),
})

function validScanRoot(source: { kind?: string; sourceType?: string; skillsRoot?: string; pluginsRoot?: string }) {
  const skills = source.skillsRoot !== undefined
  const plugins = source.pluginsRoot !== undefined
  if (source.sourceType === 'official') return !skills && !plugins
  return !(skills && plugins) && !(skills && source.kind === 'plugin') && !(plugins && source.kind === 'skill')
}

const createSourceFields = z.strictObject({
  sourceCode: marketSourceCodeSchema,
  ...sourceFields,
  enabled: sourceFields.enabled.default(false),
  sortOrder: sourceFields.sortOrder.default(0),
})
export const createMarketSourceSchema = createSourceFields.refine(validScanRoot)
export const updateMarketSourceSchema = z.strictObject(sourceFields).partial().refine(validScanRoot)
  .refine(value => Object.keys(value).length > 0)
const officialRepositoryFields = {
  gitProvider: sourceFields.gitProvider.nullable(),
  repoUrl: sourceFields.repoUrl.nullable(),
  defaultBranch: sourceFields.defaultBranch.nullable(),
}

export const adminCreateMarketSourceSchema = z.discriminatedUnion('sourceType', [
  createSourceFields.extend({ sourceType: z.literal('repository').optional().default('repository') }),
  createSourceFields.extend({
    sourceType: z.literal('official'),
    enabled: sourceFields.enabled.default(true),
    credential: marketGitCredentialSchema.optional(),
    defaultBranch: officialRepositoryFields.defaultBranch.default(null),
  }),
]).refine(validScanRoot)
// The repository validates the merged record against its selected source type.
export const adminUpdateMarketSourceSchema = z.strictObject({
  ...sourceFields,
  sourceType: z.enum(['official', 'repository']),
  credential: marketGitCredentialSchema,
  defaultBranch: sourceFields.defaultBranch.nullable(),
}).partial().refine(validScanRoot).refine(value => Object.keys(value).length > 0 && !(value.sourceType === 'repository' && value.credential))
export const marketSourceIdentifierSchema = z.strictObject({ sourceCode: marketSourceCodeSchema })

const registeredSourceFields = {
  sourceCode: marketSourceCodeSchema, ...sourceFields,
  skillCount: z.int().nonnegative().optional(),
  publishedCount: z.int().nonnegative().optional(),
  deletionBlocker: z.enum(['official', 'sync', 'cards', 'history']).nullable().optional(),
}
export const marketSourceSchema = z.discriminatedUnion('sourceType', [
  z.object({ ...registeredSourceFields, sourceType: z.literal('repository'), lastSyncedAt: timestamp.nullable().optional(),
    syncStatus: z.string().nullable().optional() }),
  z.object({
    ...registeredSourceFields,
    sourceType: z.literal('official'),
    credentialConfigured: z.boolean().optional(),
    gitUsername: marketGitCredentialSchema.shape.username.optional(),
    ...officialRepositoryFields,
  }),
])
export const marketSourcesSchema = z.object({ sources: z.array(marketSourceSchema), canManage: z.boolean() })

export const repositorySkillInstallationSchema = z.object({
  skillCode: marketSkillCodeSchema.optional(),
  pluginCode: marketSkillCodeSchema.optional(),
  pluginSkills: z.array(z.object({ id: z.string(), path: z.string() })).optional(),
  itemId: marketItemIdSchema,
  sourceCode: marketSourceCodeSchema,
  sourceName: sourceFields.name,
  title: singleLine(80),
  summary: text(500),
  authorName: singleLine(128).nullable(),
  commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  installedAt: timestamp,
  version: z.int().positive().optional(), latestVersion: z.int().positive().optional(),
  projectId: projectIdSchema.optional(),
  projectName: z.string().optional(),
})
export const repositorySkillInstallationsSchema = z.object({ items: z.array(repositorySkillInstallationSchema) })
export type RepositorySkillInstallation = z.infer<typeof repositorySkillInstallationSchema>

const itemFields = {
  sourceCode: marketSourceCodeSchema,
  kind: marketKindSchema,
  title: singleLine(80),
  summary: text(500),
  iconUrl: httpsUrl(2048).nullable(),
  authorName: singleLine(128).nullable(),
  authorAvatarUrl: httpsUrl(2048).nullable(),
  category: marketCategorySchema.nullable(),
  tags: z.array(singleLine(40)).max(20),
  repoPath,
  repoPathType: z.enum(['directory', 'file']),
  repoRefType: z.enum(['branch', 'tag', 'commit']).nullable(),
  repoRef: gitRef.nullable(),
  status: marketItemStatusSchema,
}

export const createMarketItemSchema = z.strictObject({
  ...itemFields,
  iconUrl: itemFields.iconUrl.default(null),
  authorName: itemFields.authorName.default(null),
  authorAvatarUrl: itemFields.authorAvatarUrl.default(null),
  category: itemFields.category.default(null),
  tags: itemFields.tags.default(() => []),
  repoPath: itemFields.repoPath.default(''),
  repoPathType: itemFields.repoPathType.default('directory'),
  repoRefType: itemFields.repoRefType.default(null),
  repoRef: itemFields.repoRef.default(null),
  status: itemFields.status.default('draft'),
}).refine(value => {
  if (!value.repoPath && value.repoPathType === 'file') return false
  if ((value.repoRefType === null) !== (value.repoRef === null)) return false
  return value.repoRefType !== 'commit' || /^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(value.repoRef ?? '')
})
const marketItemRevision = z.string().regex(/^[a-f0-9]{64}$/)
export const updateMarketItemSchema = z.strictObject(itemFields).omit({ kind: true }).partial()
  .extend({ expectedRevision: marketItemRevision, status: z.literal('published').optional() })
  .refine(value => Object.keys(value).length > 1)
export const marketItemSchema = z.object({
  id: marketItemIdSchema,
  revision: marketItemRevision.optional(),
  ...itemFields,
  skillCode: marketSkillCodeSchema.nullable(),
  pluginCode: marketSkillCodeSchema.nullable().optional(),
  version: z.int().positive().optional(), syncManaged: z.boolean().optional(),
  installationCount: z.int().nonnegative().optional(),
  deletionBlocker: z.enum(['published', 'sync', 'installed', 'pending']).nullable().optional(),
  sourceName: sourceFields.name,
  publishedAt: timestamp.nullable(),
  browseUrl: httpsUrl(8192),
}).refine(item => item.kind === 'skill' ? item.skillCode !== null && item.pluginCode == null : item.skillCode === null, { path: ['skillCode'] })
export const marketItemsSchema = z.object({
  items: z.array(marketItemSchema),
  nextCursor: z.string().nullable(),
  categories: z.array(z.string()),
})
export const marketItemPageSchema = z.object({
  items: z.array(marketItemSchema),
  total: z.int().nonnegative(),
  page: z.int().positive(),
})

export type MarketKind = z.infer<typeof marketKindSchema>
export type MarketItemStatus = z.infer<typeof marketItemStatusSchema>
export type MarketSource = z.infer<typeof marketSourceSchema>
export type RepositoryMarketSource = Extract<MarketSource, { sourceType: 'repository' }>
export type OfficialMarketSource = Extract<MarketSource, { sourceType: 'official' }>
export type MarketSources = z.infer<typeof marketSourcesSchema>
export type MarketItem = z.infer<typeof marketItemSchema>
export type MarketItems = z.infer<typeof marketItemsSchema>
export type MarketItemPage = z.infer<typeof marketItemPageSchema>
export type CreateMarketSourceInput = z.infer<typeof createMarketSourceSchema>
export type AdminCreateMarketSourceInput = z.infer<typeof adminCreateMarketSourceSchema>
export type AdminUpdateMarketSourceInput = z.infer<typeof adminUpdateMarketSourceSchema>
export type UpdateMarketSourceInput = z.infer<typeof updateMarketSourceSchema>
export type CreateMarketItemInput = z.infer<typeof createMarketItemSchema>
export type UpdateMarketItemInput = z.infer<typeof updateMarketItemSchema>
