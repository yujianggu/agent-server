import { z } from 'zod'
import { bigintIdSchema, idSchema } from './primitives.js'

export const homeWorkItemIdSchema = bigintIdSchema
export const homeWorkItemReferenceSchema = homeWorkItemIdSchema.or(idSchema)
const text = (limit: number) => z.string().trim().min(1).max(limit).refine(value => !value.includes('\0'), '内容含无效字符。')
const fields = {
  kind: z.enum(['issue', 'work-order', 'verification']),
  title: text(200),
  summary: text(2000),
  source: text(120),
  reference: text(120),
  task: text(200),
  dueDate: z.iso.date(),
}
export const createHomeWorkItemSchema = z.strictObject(fields)
  .partial({ summary: true, source: true, reference: true, task: true, dueDate: true })
  .refine(item => !item.dueDate || Boolean(item.task), { path: ['task'], message: '设置截止日期时需要填写待办事项。' })
export const completeHomeWorkItemSchema = z.strictObject({ note: text(2000) })
export const homeWorkItemSchema = z.object({
  ...fields,
  id: homeWorkItemIdSchema,
  summary: fields.summary.nullable(), source: fields.source.nullable(), reference: fields.reference.nullable(),
  task: fields.task.nullable(), dueDate: fields.dueDate.nullable(),
  completedAt: z.iso.datetime().nullable(), completionNote: z.string().nullable(), updatedAt: z.iso.datetime(),
})
export const homeWorkItemsSchema = z.object({ items: z.array(homeWorkItemSchema) })
export type HomeWorkItem = z.infer<typeof homeWorkItemSchema>
export type CreateHomeWorkItem = z.infer<typeof createHomeWorkItemSchema>
