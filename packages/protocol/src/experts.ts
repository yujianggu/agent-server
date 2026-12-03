import { z } from 'zod'
import { idSchema } from './primitives.js'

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
  description: multiline.trim().max(1000, '专家描述最多 1,000 个字符'),
  category: singleLine.max(80, '业务分类最多 80 个字符'),
  instruction: multiline.max(20_000, '专家指令最多 20,000 个字符')
    .refine((value) => value.trim().length > 0, '请输入专家指令'),
  skillIds: bindingIds,
  pluginIds: bindingIds,
}
const folderId = idSchema.nullable()
const folderName = singleLine.min(1, '请输入目录名称').max(80, '目录名称最多 80 个字符')

export const expertInputSchema = z.strictObject({
  name: fields.name,
  code,
  description: fields.description.optional(),
  category: fields.category.optional(),
  folderId: folderId.optional(),
  instruction: fields.instruction,
  skillIds: fields.skillIds.optional(),
  pluginIds: fields.pluginIds.optional(),
})
export const expertUpdateSchema = z.strictObject({ ...fields, folderId, enabled: z.boolean() }).partial()
  .refine((value) => Object.values(value).some((field) => field !== undefined), '请选择要更新的字段')
export const expertPinSchema = z.strictObject({ pinned: z.boolean() })
export const expertDeleteSchema = z.object({ id: idSchema })

export const expertSchema = z.object({
  ...fields,
  id: idSchema,
  code,
  instruction: fields.instruction.optional(),
  enabled: z.boolean(),
  pinned: z.boolean().default(false),
  folderId: folderId.default(null),
  builtin: z.boolean(),
  canManage: z.boolean(),
  version: z.number().int().positive(),
})
export const expertsSchema = z.array(expertSchema)
export const expertFolderInputSchema = z.strictObject({ name: folderName })
export const expertFolderSchema = expertFolderInputSchema.extend({ id: idSchema, canManage: z.boolean() })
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
export type ExpertCapabilities = z.infer<typeof expertCapabilitiesSchema>
