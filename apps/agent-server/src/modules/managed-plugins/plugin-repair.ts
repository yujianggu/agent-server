import { isDeepStrictEqual } from 'node:util'
import { systemPluginMetadataSchema } from '@agent-server/protocol'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { checkAccess } from '../../adapters/persistence/model.js'
import { lockInstallCatalog } from '../../adapters/persistence/skill-install-git-operations.js'
import { readFiles } from '../../adapters/persistence/system-skills.js'
import { withAuditUser } from '../../audit-actor.js'
import { ServiceError } from '../../service-error.js'
import { ManagedSkillGit } from '../managed-skills/git-repository.js'
import { storedSystemSkillPath } from '../managed-skills/install-paths.js'
import type { SkillInstallSync } from '../managed-skills/install-sync.js'
import { packageTransaction } from '../managed-skills/records.js'
import { beginSystemWrite, finishSystemWrite, markSystemPush, retireSystemWrite } from '../managed-skills/system-install-journal.js'
import type { PluginReference, PluginScope } from './plugin-checkout.js'

type Sync = Pick<SkillInstallSync, 'systemRepository' | 'repairInstalled' | 'refreshSystemCheckout'>
type Slot = { installationId: string; revision?: string; pluginCode: string }
type Row = { id: string | number; package_code: string; installation_metadata: unknown; updated_by_user_id: string }
const changed = () => new ServiceError('PLUGIN_SELECTION_CHANGED', 409)
const remote = (git: unknown) => git instanceof ManagedSkillGit ? git.remote : null

export class PluginRepair {
  constructor(private readonly database: Database, private readonly sync: Sync) {}

  async repair(scope: PluginScope, targets: readonly PluginReference[], signal: AbortSignal) {
    let failed = false
    for (const target of targets) {
      signal.throwIfAborted()
      await this.database.transaction(tx => checkAccess(tx, scope, scope.projectId))
      try {
        if (target.scope === 'system') await this.restoreSystem(target, signal, scope)
        else await this.sync.repairInstalled({
          ownerUserId: scope.userId, ...(target.scope === 'project' && { projectId: scope.projectId }),
          skillCode: target.pluginCode, version: target.version, commit: target.commit,
          installationId: target.installationId, source: target.source,
          ...(target.source === 'repository' ? { marketItemId: target.marketItemId } : { workId: target.workId }),
        })
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof ServiceError && error.code === 'PLUGIN_SELECTION_CHANGED') throw error
        failed = true
      }
    }
    if (failed) throw new ServiceError('PLUGIN_SOURCE_UNAVAILABLE', 503)
  }

  // Only unmarked external snapshots need a one-time copy. Leave display-only rows alone.
  async backfill(signal: AbortSignal) {
    let cursor = '0'
    let failed = false
    while (!signal.aborted) {
      const rows = await this.database.transaction(tx => tx.rows<Row>(`SELECT id, package_code, installation_metadata
        FROM managed_package_installations WHERE package_kind='plugin' AND scope_type='system'
        AND id > CAST($1 AS BIGINT) ORDER BY id LIMIT 128`, [cursor]))
      if (!rows.length) break
      for (const row of rows) {
        signal.throwIfAborted()
        cursor = String(row.id)
        const { data: pin } = systemPluginMetadataSchema.safeParse(row.installation_metadata)
        if (!pin || pin.sourceType !== 'repository' || pin.installedRepository) continue
        try {
          await this.restoreSystem({ installationId: cursor, pluginCode: row.package_code, revision: pin.revision }, signal)
        } catch { failed = true }
      }
    }
    if (failed) throw new ServiceError('PLUGIN_SOURCE_UNAVAILABLE', 503)
  }

  private transaction<T>(action: (tx: Transaction) => Promise<T>) {
    return withAuditUser('system', () => this.database.transaction(async raw => {
      const tx = packageTransaction(raw, 'plugin')
      await lockInstallCatalog(tx)
      return action(tx)
    }))
  }

  private async current(tx: Transaction, slot: Slot) {
    const [row] = await tx.rows<Row>(`SELECT package_code, installation_metadata, updated_by_user_id
      FROM managed_package_installations WHERE package_kind='plugin' AND scope_type='system'
      AND id=CAST($1 AS BIGINT) FOR UPDATE`, [slot.installationId])
    const { data: pin } = systemPluginMetadataSchema.safeParse(row?.installation_metadata)
    if (!pin || row?.package_code !== slot.pluginCode || pin.revision !== slot.revision) throw changed()
    return { pin, installer: row.updated_by_user_id, git: await this.sync.systemRepository(tx) }
  }

  private async restoreSystem(slot: Slot, signal: AbortSignal, scope?: PluginScope) {
    const initial = await this.transaction(async tx => {
      const plan = await this.current(tx, slot)
      return { ...plan, source: plan.pin.sourceType === 'repository' ? await this.sync.systemRepository(tx, true) : plan.git }
    })
    const { pin, source, git } = initial
    const skillCode = slot.pluginCode
    const path = storedSystemSkillPath(pin, skillCode)
    const { files } = await readFiles(source, 'plugin', { candidate: pin, skillCode, contentHash: pin.contentHash })
    const verify = async (tx: Transaction) => {
      signal.throwIfAborted()
      if (scope) await checkAccess(tx, scope, scope.projectId)
      const current = await this.current(tx, slot)
      if (!isDeepStrictEqual(current.pin, pin) || remote(git) !== remote(current.git)) throw changed()
    }
    const legacy = pin.sourceType === 'repository' && !pin.installedRepository
    const metadata = legacy ? { ...pin, installedRepository: 'official' as const, installedByUserId: initial.installer } : pin
    const write = await this.transaction(async tx => {
      await verify(tx)
      return beginSystemWrite(tx, 'system', skillCode, metadata, git)
    })
    let pushed = false
    try {
      await git.ensureInstalled(path, files, 'plugin', tree => this.transaction(async tx => {
        await verify(tx)
        await markSystemPush(tx, write, tree)
      }))
      pushed = true
      await this.transaction(async tx => {
        await verify(tx)
        await finishSystemWrite(tx, write)
        if (legacy) await tx.run(`UPDATE managed_package_installations SET installation_metadata=$2::jsonb
          WHERE id=CAST($1 AS BIGINT) AND package_kind='plugin' AND scope_type='system'`, [slot.installationId, JSON.stringify(metadata)])
      })
    } catch (error) {
      await this.transaction(tx => retireSystemWrite(tx, write.id, write.token, pushed))
      throw error
    }
    this.sync.refreshSystemCheckout()
  }
}
