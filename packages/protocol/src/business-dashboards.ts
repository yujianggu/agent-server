import { z } from 'zod'
import { businessSystemUrlSchema } from './business-systems.js'
import { dashboardIdSchema, dashboardReferenceSchema } from './primitives.js'

export { dashboardIdSchema, dashboardReferenceSchema } from './primitives.js'

const nameSchema = z.string().trim().min(1).max(120).regex(/^[^\u0000-\u001f\u007f]+$/)
const embedUrlSchema = businessSystemUrlSchema.refine(value =>
  /^https:\/\//i.test(value) && value.length <= 2048)

export const businessDashboardFolderInputSchema = z.strictObject({ name: nameSchema })
export const businessDashboardReportInputSchema = z.strictObject({
  folderId: dashboardReferenceSchema, name: nameSchema, embedUrl: embedUrlSchema,
})
export const businessDashboardCreateReportInputSchema = businessDashboardReportInputSchema.partial({ folderId: true })

export const businessDashboardFolderSchema = businessDashboardFolderInputSchema.extend({ id: dashboardIdSchema })
export const businessDashboardReportSchema = businessDashboardReportInputSchema.extend({ id: dashboardIdSchema, folderId: dashboardIdSchema })
export const businessDashboardPinInputSchema = z.strictObject({ pinned: z.boolean() })
export const businessDashboardPinSchema = businessDashboardPinInputSchema.extend({ id: dashboardIdSchema })
const directoryFolderSchema = businessDashboardFolderSchema.extend({ reports: z.array(businessDashboardReportSchema) })
export const businessDashboardDirectorySchema = z.object({
  canManage: z.boolean(), folders: z.array(directoryFolderSchema), pinnedReportIds: z.array(dashboardIdSchema).default([]),
})

export function businessDashboardPagePath(pathname: string) {
  const match = /^\/business-dashboards(?:\/([^/]+))?\/?$/.exec(pathname)
  if (!match || (match[1] && !dashboardReferenceSchema.safeParse(match[1]).success)) return
  return { reportId: match[1] }
}

export type BusinessDashboardFolderInput = z.infer<typeof businessDashboardFolderInputSchema>
export type BusinessDashboardReportInput = z.infer<typeof businessDashboardReportInputSchema>
export type BusinessDashboardCreateReportInput = z.infer<typeof businessDashboardCreateReportInputSchema>
export type BusinessDashboardFolder = z.infer<typeof businessDashboardFolderSchema>
export type BusinessDashboardReport = z.infer<typeof businessDashboardReportSchema>
export type BusinessDashboardDirectoryFolder = z.infer<typeof directoryFolderSchema>
export type BusinessDashboardDirectory = z.infer<typeof businessDashboardDirectorySchema>
