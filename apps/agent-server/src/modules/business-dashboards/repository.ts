import type {
  BusinessDashboardCreateReportInput, BusinessDashboardDirectory, BusinessDashboardFolder, BusinessDashboardFolderInput,
  BusinessDashboardReport,
} from '@agent-server/protocol'
import type { Actor } from '../conversations/ports/conversation-repository.js'

export type DashboardWrite = { id: string; key?: never } | { id?: never; key: string }

export interface BusinessDashboardRepository {
  list(actor: Actor): Promise<Omit<BusinessDashboardDirectory, 'canManage'>>
  resolveReportId(actor: Actor, reference: string): Promise<string>
  pin(actor: Actor, id: string, pinned: boolean): Promise<{ id: string; pinned: boolean }>
  saveFolder(actor: Actor, input: BusinessDashboardFolderInput, target: DashboardWrite): Promise<BusinessDashboardFolder>
  saveReport(actor: Actor, input: BusinessDashboardCreateReportInput, target: DashboardWrite): Promise<BusinessDashboardReport>
  removeFolder(actor: Actor, id: string): Promise<string>
  removeReport(actor: Actor, id: string): Promise<string>
}
