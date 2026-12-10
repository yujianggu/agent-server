import { z } from 'zod'
import { directoryIcons } from './directory-icons.js'
import { expertIdSchema, idSchema } from './primitives.js'

export function isExpertPagePath(pathname: string): boolean {
  const match = /^\/experts(?:\/([^/]+))?\/?$/.exec(pathname)
  return match !== null && (match[1] === undefined || expertIdSchema.safeParse(match[1]).success)
}

export const defaultExpertIcon = 'graduation-cap'
export const expertIcons = [defaultExpertIcon, ...directoryIcons] as const
export type ExpertIcon = typeof expertIcons[number]

const singleLine = z.string().refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value), '请使用单行文本')
  .trim().normalize('NFC')
const multiline = z.string().refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cs}]/u.test(value), '文本含有无效字符')

const code = z.string().trim().toLowerCase().min(2).max(48)
  .regex(/^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/u, '代号须以字母开头，可包含小写字母、数字、短横线和下划线')
const resourceId = z.string().min(1).max(240).refine((value) => !/[\s\p{Cc}\p{Cs}]/u.test(value), '资源标识无效')
const bindingIds = z.array(resourceId).max(20)
  .refine((items) => new Set(items).size === items.length, '请移除重复绑定')

const fields = {
  name: singleLine.min(1, '请输入专家名称').max(80, '专家名称最多 80 个字符'),
  icon: z.enum(expertIcons),
  description: multiline.trim().max(1000, '专家描述最多 1,000 个字符'),
  category: singleLine.max(80, '业务分类最多 80 个字符'),
  instruction: multiline.max(20_000, '专家指令最多 20,000 个字符')
    .refine((value) => value.trim().length > 0, '请输入专家指令'),
  skillIds: bindingIds,
  pluginIds: bindingIds,
}
export const expertFolderIdSchema = expertIdSchema
export const expertFolderReferenceSchema = expertFolderIdSchema.or(idSchema)
const folderReference = expertFolderReferenceSchema.nullable()
const version = z.number().int().positive()
const memberId = z.string().min(1).max(128).refine(value => !/[\p{Cc}\p{Cs}]/u.test(value))
const folderFields = {
  name: singleLine.min(1, '请输入分类名称').max(80, '分类名称最多 80 个字符'),
  icon: z.enum(directoryIcons),
  description: multiline.trim().max(1000, '分类描述最多 1,000 个字符'),
}

export const expertInputSchema = z.strictObject({
  name: fields.name,
  icon: fields.icon.optional(),
  code,
  description: fields.description.optional(),
  category: fields.category.optional(),
  folderId: folderReference.optional(),
  instruction: fields.instruction,
  skillIds: fields.skillIds.optional(),
  pluginIds: fields.pluginIds.optional(),
})
export const expertUpdateSchema = z.strictObject({ ...fields, folderId: folderReference, enabled: z.boolean() }).partial()
  .refine((value) => Object.values(value).some((field) => field !== undefined), '请选择要更新的字段')
export const expertPinSchema = z.strictObject({ pinned: z.boolean() })
export const expertDeleteSchema = z.object({ id: expertIdSchema })
export const expertSourceSchema = z.enum(['builtin', 'owner', 'shared', 'market'])

export const expertSchema = z.object({
  ...fields,
  icon: fields.icon.default(defaultExpertIcon),
  id: expertIdSchema,
  code,
  instruction: fields.instruction.optional(),
  enabled: z.boolean(),
  pinned: z.boolean().default(false),
  folderId: expertFolderIdSchema.nullable().default(null),
  builtin: z.boolean(),
  canManage: z.boolean(),
  version,
  source: expertSourceSchema.optional(),
  installedVersion: version.nullable().optional(),
})
export const expertsSchema = z.array(expertSchema)
const marketTaxonomyIdSchema = z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/u)
const expertMarketTaxonomyNodeSchema = z.object({ id: marketTaxonomyIdSchema, name: z.string() })
export const expertMarketClassificationSchema = z.object({
  domain: expertMarketTaxonomyNodeSchema,
  category: expertMarketTaxonomyNodeSchema,
})
export const expertMarketDomainSchema = expertMarketTaxonomyNodeSchema.extend({
  categories: z.array(expertMarketTaxonomyNodeSchema),
})
export const expertMarketTaxonomySchema = z.array(expertMarketDomainSchema)
export const expertMarketEntrySchema = z.object({
  id: expertIdSchema, name: fields.name, icon: fields.icon, description: fields.description,
  version, enabled: z.boolean(), author: z.string(), installedVersion: version.nullable(), canManage: z.boolean(),
  classification: expertMarketClassificationSchema.nullable(),
  capabilities: z.object({ skills: z.array(z.string()), plugins: z.array(z.string()) })
    .nullable().default({ skills: [], plugins: [] }),
})
export const expertMarketSchema = z.array(expertMarketEntrySchema)
export const expertSharesSchema = z.array(z.object({ id: memberId, name: z.string(), shared: z.boolean() }))
export const expertPublicationSchema = z.object({
  state: z.enum(['unpublished', 'listed', 'unlisted']),
  version: version.nullable(),
  classification: expertMarketClassificationSchema.nullable(),
})
export const expertShareInputSchema = z.strictObject({ userId: memberId, shared: z.boolean() })
export const expertPublicationInputSchema = z.strictObject({
  listed: z.boolean(), version: version.optional(), categoryId: marketTaxonomyIdSchema.optional(),
})
export const expertMarketClassificationInputSchema = z.strictObject({ categoryId: marketTaxonomyIdSchema })
export const expertInstallationInputSchema = z.strictObject({ installed: z.boolean(), version: version.optional() })
export const expertAvailabilityInputSchema = z.strictObject({
  enabled: z.boolean(), reason: multiline.trim().max(500).optional(),
})
const count = z.number().int().nonnegative()
export const expertDisableImpactSchema = z.object({ affectedUsers: count, conversations: count, queued: count, dispatched: count })
export const expertFolderInputSchema = z.strictObject({
  name: folderFields.name, icon: folderFields.icon.optional(), description: folderFields.description.optional(),
})
export const expertFolderUpdateSchema = z.strictObject(folderFields).partial()
  .refine(value => Object.values(value).some(field => field !== undefined), '请选择要更新的字段')
export const expertFolderSchema = z.strictObject({
  name: folderFields.name, icon: folderFields.icon.default('folder'), description: folderFields.description.default(''),
  id: expertFolderIdSchema, canManage: z.boolean(),
})
export const expertFolderDeleteSchema = expertFolderSchema.pick({ id: true })
export const expertFoldersSchema = z.array(expertFolderSchema)

const capabilityOption = z.object({
  id: resourceId,
  name: z.string().min(1),
  version: z.string().min(1).max(240),
})
export const expertCapabilitiesSchema = z.object({ skills: z.array(capabilityOption), plugins: z.array(capabilityOption) })

export type ExpertInput = z.infer<typeof expertInputSchema>
export type ExpertUpdate = z.infer<typeof expertUpdateSchema>
export type Expert = z.infer<typeof expertSchema>
export type ExpertFolder = z.infer<typeof expertFolderSchema>
export type ExpertFolderInput = z.infer<typeof expertFolderInputSchema>
export type ExpertFolderUpdate = z.infer<typeof expertFolderUpdateSchema>
export type ExpertCapabilities = z.infer<typeof expertCapabilitiesSchema>
export type ExpertSource = z.infer<typeof expertSourceSchema>
export type ExpertMarketEntry = z.infer<typeof expertMarketEntrySchema>
export type ExpertMarketDomain = z.infer<typeof expertMarketDomainSchema>
export type ExpertMarketClassification = z.infer<typeof expertMarketClassificationSchema>
export type ExpertShares = z.infer<typeof expertSharesSchema>
export type ExpertPublication = z.infer<typeof expertPublicationSchema>
export type ExpertShareInput = z.infer<typeof expertShareInputSchema>
export type ExpertPublicationInput = z.infer<typeof expertPublicationInputSchema>
export type ExpertInstallationInput = z.infer<typeof expertInstallationInputSchema>
export type ExpertDisableImpact = z.infer<typeof expertDisableImpactSchema>
