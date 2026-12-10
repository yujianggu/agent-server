import { z } from 'zod'
import { dataDictionaryCodeSchema } from './data-dictionaries.js'

export const workDirectoryIdSchema = z.string().regex(/^[1-9]\d{0,18}$/)
  .refine(id => id.length < 19 || id <= '9223372036854775807')

export const setWorkDirectorySchema = z.strictObject({
  dirTypeCode: dataDictionaryCodeSchema,
  directoryPath: z.string().trim().min(1).max(4096).refine(value => !value.includes('\u0000')),
})

const workDirectoryTypeSchema = z.strictObject({ code: dataDictionaryCodeSchema, name: z.string() })
export const workDirectorySchema = setWorkDirectorySchema.extend({ id: workDirectoryIdSchema, name: z.string() })
export const workDirectoryListSchema = z.strictObject({ items: z.array(workDirectorySchema), types: z.array(workDirectoryTypeSchema) })
export type WorkDirectory = z.infer<typeof workDirectorySchema>
export type WorkDirectoryType = z.infer<typeof workDirectoryTypeSchema>
