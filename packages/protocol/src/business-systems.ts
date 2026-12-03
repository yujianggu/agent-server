import { z } from 'zod'

export const businessSystemUrlSchema = z.string().trim().refine((value) => {
  if (!/^https?:\/\/[^/]/i.test(value) || /[\u0000-\u0020\u007f\\]/.test(value)) return false
  try {
    const url = new URL(value)
    return !url.username && !url.password
  } catch {
    return false
  }
})

const businessSystemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().nullable(),
  productOwnerName: z.string().nullable(),
  technicalOwnerName: z.string().nullable(),
  url: businessSystemUrlSchema.nullable(),
})

const businessSystemCategorySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  systems: z.array(businessSystemSchema),
})

export const businessSystemDirectorySchema = z.object({ categories: z.array(businessSystemCategorySchema) })

export type BusinessSystem = z.infer<typeof businessSystemSchema>
export type BusinessSystemCategory = z.infer<typeof businessSystemCategorySchema>
export type BusinessSystemDirectory = z.infer<typeof businessSystemDirectorySchema>
