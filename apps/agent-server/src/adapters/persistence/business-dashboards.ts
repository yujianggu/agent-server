import { dashboardIdSchema, idSchema } from '@agent-server/protocol'
import type {
  BusinessDashboardCreateReportInput, BusinessDashboardDirectoryFolder, BusinessDashboardFolder,
  BusinessDashboardFolderInput, BusinessDashboardReport,
} from '@agent-server/protocol'
import type { BusinessDashboardRepository, DashboardWrite } from '../../modules/business-dashboards/repository.js'
import type { Database, Transaction } from './database.js'
import { insertWithIdentity, type IdentityRow } from './generated-identity.js'
import { claimRequest, recordRequest, requestKey } from './idempotency.js'
import { checkAccess, StoreError, type Actor } from './model.js'

type DirectoryRow = { folder_id: string | number; folder_name: string } & (
  { report_id: null; report_name: null; embed_url: null } |
  { report_id: string | number; report_name: string; embed_url: string })

async function resolveReference(tx: Transaction, kind: 'folder' | 'report', reference: string) {
  if (dashboardIdSchema.safeParse(reference).success) return reference
  if (!idSchema.safeParse(reference).success) throw new StoreError('NOT_FOUND', 404)
  const [row] = await tx.rows<IdentityRow>(`SELECT COALESCE(folder_id, report_id) AS id FROM business_dashboard_legacy_ids
    WHERE resource_type = $1 AND legacy_id = $2`, [kind, reference.toLowerCase()])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  return String(row.id)
}

async function insertFolder(tx: Transaction, name: string) {
  const id = await insertWithIdentity(tx, 'INSERT INTO business_dashboard_folders (name) VALUES ($1)',
    [name])
  if (!id) throw new Error('Expected new dashboard folder ID')
  return id
}

async function lockFolder(tx: Transaction, folderId: string) {
  const [folder] = await tx.rows(`SELECT id FROM business_dashboard_folders
    WHERE id = CAST($1 AS BIGINT) FOR UPDATE`, [folderId])
  if (!folder) throw new StoreError('NOT_FOUND', 404)
}

async function defaultReportFolder(tx: Transaction) {
  const [folder] = await tx.rows<IdentityRow>(`SELECT id FROM business_dashboard_folders
    ORDER BY name, id LIMIT 1 FOR UPDATE`)
  return folder ? String(folder.id) : insertFolder(tx, '默认目录')
}

export class BusinessDashboardQueries implements BusinessDashboardRepository {
  constructor(private readonly database: Database) {}

  list(actor: Actor) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const rows = await tx.rows<DirectoryRow>(`SELECT f.id AS folder_id, f.name AS folder_name, r.id AS report_id, r.name AS report_name, r.embed_url
        FROM business_dashboard_folders f LEFT JOIN business_dashboard_reports r
          ON f.id = r.folder_id
        ORDER BY f.name, f.id, r.name, r.id`)
      const pins = await tx.rows<{ report_id: string | number }>(`SELECT report_id FROM business_dashboard_pins
        WHERE user_id = $1 ORDER BY created_at DESC, id DESC`, [actor.userId])
      const folders = new Map<string, BusinessDashboardDirectoryFolder>()
      const reportIds = new Set<string>()
      for (const { folder_id, folder_name, report_id, report_name, embed_url } of rows) {
        const folderId = String(folder_id)
        const folder = folders.get(folderId) ?? { id: folderId, name: folder_name, reports: [] }
        if (report_id !== null) {
          const id = String(report_id)
          reportIds.add(id)
          folder.reports.push({ id, folderId, name: report_name, embedUrl: embed_url })
        }
        folders.set(folderId, folder)
      }
      return {
        folders: [...folders.values()],
        pinnedReportIds: pins.map(({ report_id }) => String(report_id)).filter(id => reportIds.has(id)),
      }
    })
  }

  resolveReportId(actor: Actor, reference: string) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const id = await resolveReference(tx, 'report', reference)
      const [report] = await tx.rows('SELECT 1 FROM business_dashboard_reports WHERE id = CAST($1 AS BIGINT)',
        [id])
      if (!report) throw new StoreError('NOT_FOUND', 404)
      return id
    })
  }

  pin(actor: Actor, reference: string, pinned: boolean) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const id = await resolveReference(tx, 'report', reference)
      const [report] = await tx.rows(`SELECT id FROM business_dashboard_reports
        WHERE id = CAST($1 AS BIGINT) FOR SHARE`, [id])
      if (!report) throw new StoreError('NOT_FOUND', 404)
      const values = [actor.userId, id]
      if (pinned) {
        await tx.run(`INSERT INTO business_dashboard_pins (user_id, report_id)
          VALUES ($1, $2) ON CONFLICT DO NOTHING`, values)
      } else {
        await tx.run(`DELETE FROM business_dashboard_pins
          WHERE user_id = $1 AND report_id = CAST($2 AS BIGINT)`, values)
      }
      return { id, pinned }
    })
  }

  saveFolder(actor: Actor, input: BusinessDashboardFolderInput, target: DashboardWrite) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const key = target.key && requestKey(actor, 'business-dashboards', 'create-folder', target.key)
      const previous = key && await claimRequest<BusinessDashboardFolder>(tx, key, input)
      if (previous) return { ...previous, id: await resolveReference(tx, 'folder', previous.id) }
      const { name } = input
      const id = target.id ? await resolveReference(tx, 'folder', target.id)
        : await insertFolder(tx, name)
      if (target.id) {
        await lockFolder(tx, id)
        await tx.run('UPDATE business_dashboard_folders SET name = $2 WHERE id = CAST($1 AS BIGINT)',
          [id, name])
      }
      const result = { id, name }
      if (key) await recordRequest(tx, key, result)
      return result
    })
  }

  saveReport(actor: Actor, input: BusinessDashboardCreateReportInput, target: DashboardWrite) {
    return this.database.transaction(async tx => {
      // Take the platform lock before the account lock, as account administration does.
      if (!input.folderId) await tx.rows('SELECT id FROM schema_migrations ORDER BY id LIMIT 1 FOR UPDATE')
      await checkAccess(tx, actor, null)
      const key = target.key && requestKey(actor, 'business-dashboards', 'create-report', target.key)
      const previous = key && await claimRequest<BusinessDashboardReport>(tx, key, input)
      if (previous) return { ...previous,
        id: await resolveReference(tx, 'report', previous.id),
        folderId: await resolveReference(tx, 'folder', previous.folderId),
      }
      const { name, embedUrl } = input
      const folderId = input.folderId ? await resolveReference(tx, 'folder', input.folderId)
        : await defaultReportFolder(tx)
      if (input.folderId) await lockFolder(tx, folderId)
      let id: string | null
      if (target.id) {
        id = await resolveReference(tx, 'report', target.id)
        const [report] = await tx.rows(`SELECT id FROM business_dashboard_reports
          WHERE id = CAST($1 AS BIGINT) FOR UPDATE`, [id])
        if (!report) throw new StoreError('NOT_FOUND', 404)
        await tx.run(`UPDATE business_dashboard_reports SET folder_id = CAST($2 AS BIGINT), name = $3, embed_url = $4
          WHERE id = CAST($1 AS BIGINT)`, [id, folderId, name, embedUrl])
      } else {
        id = await insertWithIdentity(tx, `INSERT INTO business_dashboard_reports (folder_id, name, embed_url)
          VALUES (CAST($1 AS BIGINT), $2, $3)`, [folderId, name, embedUrl])
      }
      if (!id) throw new Error('Expected dashboard report ID')
      const result = { id, folderId, name, embedUrl }
      if (key) await recordRequest(tx, key, result)
      return result
    })
  }

  removeFolder(actor: Actor, reference: string) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const id = await resolveReference(tx, 'folder', reference)
      const values = [id]
      await lockFolder(tx, id)
      const [report] = await tx.rows(`SELECT 1 FROM business_dashboard_reports
        WHERE folder_id = CAST($1 AS BIGINT) LIMIT 1`, values)
      if (report) throw new StoreError('DASHBOARD_FOLDER_NOT_EMPTY', 409)
      await tx.run('DELETE FROM business_dashboard_folders WHERE id = CAST($1 AS BIGINT)', values)
      return id
    })
  }

  removeReport(actor: Actor, reference: string) {
    return this.database.transaction(async tx => {
      await checkAccess(tx, actor, null)
      const id = await resolveReference(tx, 'report', reference)
      const removed = await tx.run('DELETE FROM business_dashboard_reports WHERE id = CAST($1 AS BIGINT)',
        [id])
      if (!removed) throw new StoreError('NOT_FOUND', 404)
      return id
    })
  }
}
