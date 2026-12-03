import { z } from 'zod'

export const modelIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:\/@+-]{0,127}$/)
export const modelOptionSchema = z.object({
  id: modelIdSchema,
  name: z.string().min(1).max(160),
  description: z.string().max(500).optional(),
})
export const modelCatalogSchema = z.object({
  models: z.array(modelOptionSchema),
  defaultModelId: modelIdSchema.optional(),
})

export type ModelOption = z.infer<typeof modelOptionSchema>
export type ModelCatalog = z.infer<typeof modelCatalogSchema>
