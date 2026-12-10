import { z } from 'zod'
import { directoryIcons } from './directory-icons.js'

export type DataDictionaryJson = null | boolean | number | string | DataDictionaryJson[] | { [key: string]: DataDictionaryJson }

export const dataDictionaryMaxValues = 1000
export const dataDictionaryMaxBytes = 1024 * 1024
const invalidText = /\u0000|\p{Surrogate}/u
export const dataDictionaryCodeSchema = z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/)
const name = z.string().trim().min(1).max(100).refine(value => !invalidText.test(value))
const description = z.string().trim().max(1000).refine(value => !invalidText.test(value)).nullable()
const icon = z.enum(directoryIcons).nullable()
const enabled = z.boolean()
const structure = z.enum(['flat', 'two_level'])
const sortOrder = z.int().min(0).max(2147483647)

function validJson(candidate: unknown): candidate is DataDictionaryJson {
  const pending = [{ value: candidate, depth: 0 }]
  while (pending.length) {
    const { value, depth } = pending.pop()!
    if (depth > 32) return false
    if (value === null || typeof value === 'boolean') continue
    if (typeof value === 'number' && Number.isFinite(value)) continue
    if (typeof value === 'string' && !invalidText.test(value)) continue
    if (typeof value !== 'object') return false
    if (!Array.isArray(value) && ![null, Object.prototype].includes(Object.getPrototypeOf(value))) return false
    for (const [key, child] of Object.entries(value)) {
      if (invalidText.test(key)) return false
      pending.push({ value: child, depth: depth + 1 })
    }
  }
  return true
}

const valueJson = z.custom<DataDictionaryJson>(validJson)
const typeFields = { code: dataDictionaryCodeSchema, name, structure, description, enabled, icon }
const valueFields = { code: dataDictionaryCodeSchema, name, parentCode: dataDictionaryCodeSchema.nullable(), valueJson, sortOrder, enabled }
export const dataDictionaryValueSchema = z.strictObject(valueFields)
export const dataDictionarySummarySchema = z.strictObject({ ...typeFields, valueCount: z.int().nonnegative() })
const documentType = z.strictObject({ ...typeFields, values: z.array(dataDictionaryValueSchema).max(dataDictionaryMaxValues) })
export const dataDictionaryDetailSchema = documentType.extend({ valueCount: z.int().nonnegative() })
export const dataDictionaryListSchema = z.strictObject({ items: z.array(dataDictionarySummarySchema) })
export const createDataDictionarySchema = z.strictObject({ ...typeFields, enabled: enabled.optional(), description: description.optional(), icon: icon.optional() })
export const updateDataDictionarySchema = z.strictObject({ name, description, enabled, icon }).partial()
  .refine(value => Object.keys(value).length > 0)
export const createDataDictionaryValueSchema = z.strictObject({
  ...valueFields, parentCode: valueFields.parentCode.optional(), valueJson: valueJson.optional(), sortOrder: sortOrder.optional(), enabled: enabled.optional(),
})
export const updateDataDictionaryValueSchema = z.strictObject({ name, valueJson, sortOrder, enabled }).partial()
  .refine(value => Object.keys(value).length > 0)
export const dataDictionaryDocumentSchema = z.strictObject({ schemaVersion: z.literal(1), type: documentType }).refine(({ type }) => {
  const codes = new Set(type.values.map(value => value.code))
  if (codes.size !== type.values.length) return false
  const roots = new Set(type.values.filter(value => value.parentCode === null).map(value => value.code))
  return type.values.every(value => value.parentCode === null
    || (type.structure === 'two_level' && roots.has(value.parentCode)))
})
const revision = z.string().regex(/^[a-f0-9]{64}$/)
export const dataDictionaryImportPreviewSchema = z.strictObject({
  code: dataDictionaryCodeSchema, name, added: z.int().nonnegative(), updated: z.int().nonnegative(), removed: z.int().nonnegative(), revision,
})
export const confirmDataDictionaryImportSchema = z.strictObject({ document: dataDictionaryDocumentSchema, revision })

export type DataDictionaryValue = z.infer<typeof dataDictionaryValueSchema>
export type DataDictionarySummary = z.infer<typeof dataDictionarySummarySchema>
export type DataDictionaryDetail = z.infer<typeof dataDictionaryDetailSchema>
export type DataDictionaryDocument = z.infer<typeof dataDictionaryDocumentSchema>
export type DataDictionaryImportPreview = z.infer<typeof dataDictionaryImportPreviewSchema>
export type CreateDataDictionaryInput = z.infer<typeof createDataDictionarySchema>
export type UpdateDataDictionaryInput = z.infer<typeof updateDataDictionarySchema>
export type CreateDataDictionaryValueInput = z.infer<typeof createDataDictionaryValueSchema>
export type UpdateDataDictionaryValueInput = z.infer<typeof updateDataDictionaryValueSchema>
