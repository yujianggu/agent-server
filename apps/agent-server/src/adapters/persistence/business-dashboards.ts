import { randomUUID } from 'node:crypto'
import type {
  BusinessDashboardCreateReportInput, BusinessDashboardDirectoryFolder, BusinessDashboardFolder,
  BusinessDashboardFolderInput, BusinessDashboardReport,
} from '@agent-server/protocol'
import type { BusinessDashboardRepository, DashboardWrite } from '../../modules/business-dashboards/repository.js'
import type { Database, Transaction } from './database.js'
import { claimRequest, recordRequest, requestKey } from './idempotency.js'
import { checkAccess, StoreError, type Actor } from './model.js'

type DirectoryRow = { folder_id: string; folder_name: string } & (
  { report_id: null; report_name: null; embed_url: null } |
  { report_id: string; report_name: string; embed_url: string })

async function lockFolder(tx: Transaction, workspaceId: string, folderId: string) {
  const [folder] = await tx.rows(`SELECT folder_id FROM business_dashboard_folders
    WHERE workspace_id = $1 AND folder_id = $2 FOR UPDATE`, [workspaceId, folderId])
  if (!folder) throw new StoreError('NOT_FOUND', 404)
}

async function defaultReportFolder(tx: Transaction, workspaceId: string) {
  // Serialize initialization of the first folder in this workspace.
  await tx.rows('SELECT 1 FROM workspaces WHERE workspace_id = $1 FOR NO KEY UPDATE', [workspaceId])
  const [folder] = await tx.rows<{ folder_id: string }>(`SELECT folder_id FROM business_dashboard_folders
    WHERE workspace_id = $1 ORDER BY name, folder_id LIMIT 1 FOR UPDATE`, [workspaceId])
  if (folder) return folder.folder_id

  const id = randomUUID()
  await tx.run('INSERT INTO business_dashboard_folders (workspace_id, folder_id, name) VALUES ($1, $2, $3)',
    [workspaceId, id, '默认目录'])
  return id
}

export class BusinessDashboardQueries implements BusinessDashboardRepository {
  constructor(private readonly database: Database) {}

  list(actor: Actor) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const rows = await tx.rows<DirectoryRow>(`SELECT f.folder_id, f.name AS folder_name, r.report_id, r.name AS report_name, r.embed_url
        FROM business_dashboard_folders f LEFT JOIN business_dashboard_reports r
          ON (f.workspace_id, f.folder_id) = (r.workspace_id, r.folder_id)
        WHERE f.workspace_id = $1
        ORDER BY f.name, f.folder_id, r.name, r.report_id`, [actor.workspaceId])
      const pins = await tx.rows<{ report_id: string }>(`SELECT report_id FROM business_dashboard_pins
        WHERE workspace_id = $1 AND user_id = $2 ORDER BY created_at DESC, id DESC`, [actor.workspaceId, actor.userId])
      const folders = new Map<string, BusinessDashboardDirectoryFolder>()
      for (const { folder_id, folder_name, report_id, report_name, embed_url } of rows) {
        const folder = folders.get(folder_id) ?? { id: folder_id, name: folder_name, reports: [] }
        if (report_id !== null) {
          folder.reports.push({ id: report_id, folderId: folder_id, name: report_name, embedUrl: embed_url })
        }
        folders.set(folder_id, folder)
      }
      const reportIds = new Set(rows.map(row => row.report_id))
      return {
        folders: [...folders.values()],
        pinnedReportIds: pins.flatMap(({ report_id }) => reportIds.has(report_id) ? [report_id] : []),
      }
    })
  }

  pin(actor: Actor, id: string, pinned: boolean) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const [report] = await tx.rows(`SELECT report_id FROM business_dashboard_reports
        WHERE workspace_id = $1 AND report_id = $2 FOR SHARE`, [actor.workspaceId, id])
      if (!report) throw new StoreError('NOT_FOUND', 404)
      const values = [actor.workspaceId, actor.userId, id]
      if (pinned) {
        await tx.run(`INSERT INTO business_dashboard_pins (workspace_id, user_id, report_id)
          VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, values)
      } else {
        await tx.run(`DELETE FROM business_dashboard_pins
          WHERE workspace_id = $1 AND user_id = $2 AND report_id = $3`, values)
      }
      return { id, pinned }
    })
  }

  saveFolder(actor: Actor, input: BusinessDashboardFolderInput, target: DashboardWrite) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const key = target.key && requestKey(actor, 'business-dashboards', 'create-folder', target.key)
      const previous = key && await claimRequest<BusinessDashboardFolder>(tx, key, input)
      if (previous) return previous
      const id = target.id ?? randomUUID()
      const { name } = input
      if (target.id) {
        await lockFolder(tx, actor.workspaceId, id)
        await tx.run('UPDATE business_dashboard_folders SET name = $3 WHERE workspace_id = $1 AND folder_id = $2',
          [actor.workspaceId, id, name])
      } else {
        await tx.run('INSERT INTO business_dashboard_folders (workspace_id, folder_id, name) VALUES ($1, $2, $3)',
          [actor.workspaceId, id, name])
      }
      const result = { id, name }
      if (key) await recordRequest(tx, key, result)
      return result
    })
  }

  saveReport(actor: Actor, input: BusinessDashboardCreateReportInput, target: DashboardWrite) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const key = target.key && requestKey(actor, 'business-dashboards', 'create-report', target.key)
      const previous = key && await claimRequest<BusinessDashboardReport>(tx, key, input)
      if (previous) return previous
      const { name, embedUrl } = input
      const folderId = input.folderId ?? await defaultReportFolder(tx, actor.workspaceId)
      if (input.folderId) await lockFolder(tx, actor.workspaceId, folderId)
      const id = target.id ?? randomUUID()
      const values = [actor.workspaceId, id, folderId, name, embedUrl]
      if (target.id) {
        const [report] = await tx.rows(`SELECT report_id FROM business_dashboard_reports
          WHERE workspace_id = $1 AND report_id = $2 FOR UPDATE`, [actor.workspaceId, id])
        if (!report) throw new StoreError('NOT_FOUND', 404)
        await tx.run(`UPDATE business_dashboard_reports SET folder_id = $3, name = $4, embed_url = $5
          WHERE workspace_id = $1 AND report_id = $2`, values)
      } else {
        await tx.run(`INSERT INTO business_dashboard_reports (workspace_id, report_id, folder_id, name, embed_url)
          VALUES ($1, $2, $3, $4, $5)`, values)
      }
      const result = { id, folderId, name, embedUrl }
      if (key) await recordRequest(tx, key, result)
      return result
    })
  }

  removeFolder(actor: Actor, id: string) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const values = [actor.workspaceId, id]
      await lockFolder(tx, actor.workspaceId, id)
      const [report] = await tx.rows(`SELECT 1 FROM business_dashboard_reports
        WHERE workspace_id = $1 AND folder_id = $2 LIMIT 1`, values)
      if (report) throw new StoreError('DASHBOARD_FOLDER_NOT_EMPTY', 409)
      await tx.run('DELETE FROM business_dashboard_folders WHERE workspace_id = $1 AND folder_id = $2', values)
    })
  }

  removeReport(actor: Actor, id: string) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const removed = await tx.run('DELETE FROM business_dashboard_reports WHERE workspace_id = $1 AND report_id = $2',
        [actor.workspaceId, id])
      if (!removed) throw new StoreError('NOT_FOUND', 404)
    })
  }
}
