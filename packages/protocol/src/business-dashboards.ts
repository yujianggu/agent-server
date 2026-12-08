import { z } from 'zod'
import { businessSystemUrlSchema } from './business-systems.js'

const nameSchema = z.string().trim().min(1).max(120).regex(/^[^\u0000-\u001f\u007f]+$/)
const embedUrlSchema = businessSystemUrlSchema.refine(value =>
  /^https:\/\//i.test(value) && value.length <= 2048)

export const businessDashboardFolderInputSchema = z.strictObject({ name: nameSchema })
export const businessDashboardReportInputSchema = z.strictObject({
  folderId: z.uuid(), name: nameSchema, embedUrl: embedUrlSchema,
})
export const businessDashboardCreateReportInputSchema = businessDashboardReportInputSchema.partial({ folderId: true })

export const businessDashboardFolderSchema = businessDashboardFolderInputSchema.extend({ id: z.uuid() })
export const businessDashboardReportSchema = businessDashboardReportInputSchema.extend({ id: z.uuid() })
export const businessDashboardPinInputSchema = z.strictObject({ pinned: z.boolean() })
export const businessDashboardPinSchema = businessDashboardPinInputSchema.extend({ id: z.uuid() })
const directoryFolderSchema = businessDashboardFolderSchema.extend({ reports: z.array(businessDashboardReportSchema) })
export const businessDashboardDirectorySchema = z.object({
  canManage: z.boolean(), folders: z.array(directoryFolderSchema), pinnedReportIds: z.array(z.uuid()).default([]),
})

export type BusinessDashboardFolderInput = z.infer<typeof businessDashboardFolderInputSchema>
export type BusinessDashboardReportInput = z.infer<typeof businessDashboardReportInputSchema>
export type BusinessDashboardCreateReportInput = z.infer<typeof businessDashboardCreateReportInputSchema>
export type BusinessDashboardFolder = z.infer<typeof businessDashboardFolderSchema>
export type BusinessDashboardReport = z.infer<typeof businessDashboardReportSchema>
export type BusinessDashboardDirectoryFolder = z.infer<typeof directoryFolderSchema>
export type BusinessDashboardDirectory = z.infer<typeof businessDashboardDirectorySchema>
