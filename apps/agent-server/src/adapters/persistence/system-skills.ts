import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { repositorySkillSourcesSchema, systemPackageMetadata, type SystemSkillCandidate,
  type SystemSkillDelete, type SystemSkillMetadata, type SystemSkillPut } from '@agent-server/protocol'
import { withAuditUser } from '../../audit-actor.js'
import { ServiceError } from '../../service-error.js'
import { validateManagedPlugin } from '../../modules/managed-plugins/validate-source.js'
import { managedPluginMarketPath, packageTransaction, storage, type PackageKind } from '../../modules/managed-skills/records.js'
import { ManagedSkillGit } from '../../modules/managed-skills/git-repository.js'
import { storedSystemSkillPath, systemSkillPath } from '../../modules/managed-skills/install-paths.js'
import { marketBranch } from '../../modules/managed-skills/draft-branch.js'
import { managedSkillMarketPath } from '../../modules/managed-skills/package-paths.js'
import { publicFailure, type SkillInstallSync } from '../../modules/managed-skills/install-sync.js'
import { readExternalPackage, type InstalledProjectionGit } from '../../modules/managed-skills/install-source.js'
import { projectedSkillHash, sourceHash } from '../../modules/managed-skills/skill-source-digest.js'
import { validateManagedSkillSource } from '../../modules/managed-skills/validate-source.js'
import { lockInstallCatalog } from './skill-install-git-operations.js'
import { systemSkillCandidate, systemSkillDirectory, type SystemSkillQuery } from './system-skill-directory.js'
import { requirePlatformAdmin } from './market.js'
import { beginSystemWrite, finishSystemWrite, markSystemPush, retireSystemWrite } from '../../modules/managed-skills/system-install-journal.js'
import { enqueueSystemCleanup } from '../../modules/managed-skills/system-install-cleanup.js'
import { markSystemResourceChange, systemRevision } from '../../modules/managed-skills/resource-changes.js'
import type { Database, Transaction } from './database.js'
import type { Actor } from './model.js'

type Selection = { skillCode: string; candidate: SystemSkillCandidate; skillId?: string; pluginId?: string; contentHash?: string }
type FileQuery = { revision: string } | { itemId: string; commit: string }
const changed = () => new ServiceError('MARKET_INSTALLATION_CHANGED', 409)
const remoteOf = (git: InstalledProjectionGit) => git instanceof ManagedSkillGit ? git.remote : null

async function installedSelection(tx: Transaction, query: FileQuery): Promise<Selection> {
  if ('itemId' in query) {
    const target = await systemSkillCandidate(tx, query.itemId, false)
    if (!target || target.candidate.commit !== query.commit) throw changed()
    return target
  }
  const [row] = await tx.rows<{ package_code: string; installation_metadata: unknown }>(
    `SELECT package_code, installation_metadata FROM managed_package_installations
      WHERE package_kind='${storage(tx).kind}' AND scope_type='system' AND ${systemRevision(tx)}=$1`, [query.revision])
  if (!row) throw changed()
  const pin = systemPackageMetadata(storage(tx).kind).parse(row.installation_metadata)
  return { skillCode: row.package_code, candidate: pin, contentHash: pin.contentHash }
}

export async function readFiles(git: InstalledProjectionGit, kind: PackageKind, { candidate, skillCode, contentHash }: Selection) {
  try {
    const { commit, sourceCode, sourceType } = candidate
    const external = sourceType === 'repository'
    const marketPath = kind === 'plugin' ? managedPluginMarketPath : managedSkillMarketPath
    const local = external ? await readExternalPackage(git, sourceCode, skillCode, commit, kind, true) : undefined
    const files = local?.files ?? repositorySkillSourcesSchema.parse(await git.read(marketBranch, marketPath(skillCode), commit))
    if (files.commit !== commit) throw changed()
    if (kind === 'plugin') {
      const plugin = local?.plugin ?? validateManagedPlugin(skillCode, files, true)
      if (plugin.packageDigest !== candidate.packageDigest || plugin.packageVersion !== candidate.packageVersion
        || !isDeepStrictEqual(plugin.pluginSkills, candidate.pluginSkills)) throw new ServiceError('PLUGIN_SOURCE_INVALID', 422)
    } else if (!external) validateManagedSkillSource(skillCode, files, true)
    const hash = external || kind === 'plugin' ? sourceHash(files) : projectedSkillHash(files)
    if (contentHash && contentHash !== hash) throw new ServiceError(kind === 'plugin' ? 'PLUGIN_SOURCE_INVALID' : 'SKILL_SOURCE_INVALID', 422)
    return { files, hash }
  } catch (error) {
    throw publicFailure(error, kind)
  }
}

async function currentSlot(tx: Transaction, input: SystemSkillPut | SystemSkillDelete) {
  const [row] = await tx.rows<{ id: string | number; installed_at: Date; installation_metadata: unknown }>(
    `SELECT id, installed_at, installation_metadata FROM managed_package_installations
      WHERE package_kind='${storage(tx).kind}' AND scope_type='system' AND package_code=$1 FOR UPDATE`, [input.skillCode])
  const metadata = row?.installation_metadata
  // Historical display-only rows have no executable version to replace.
  const parsed = metadata && typeof metadata === 'object' && 'revision' in metadata
    ? systemPackageMetadata(storage(tx).kind).safeParse(metadata) : null
  if (parsed && !parsed.success) throw changed()
  const pin = parsed?.data ?? null
  if ((pin?.revision ?? null) !== input.expectedRevision) throw changed()
  if (pin && 'candidate' in input) {
    const { candidate, skillCode } = input
    if (pin.itemId === candidate.itemId && pin.version >= candidate.version) throw changed()
    // A recreated card can reuse a version number, but never an active directory.
    if (storedSystemSkillPath(pin, skillCode) === systemSkillPath(candidate.sourceCode, skillCode, candidate.version)) {
      throw new ServiceError('SYSTEM_SKILL_PATH_IN_USE', 409)
    }
  }
  return row ? { id: String(row.id), stamp: row.installed_at.getTime(), pin } : null
}

type Slot = Awaited<ReturnType<typeof currentSlot>>
const nextStamp = (slot: Slot) => new Date(Math.max(Date.now(), (slot?.stamp ?? 0) + 1))

async function save(tx: Transaction, slot: Slot, skillCode: string, metadata: SystemSkillMetadata) {
  const id = slot?.id
  const values = [id ?? skillCode, JSON.stringify(metadata), nextStamp(slot)]
  if (id) {
    await tx.run(`UPDATE managed_package_installations SET installation_metadata=$2::jsonb, installed_at=$3
      WHERE id=CAST($1 AS BIGINT) AND package_kind='${storage(tx).kind}' AND scope_type='system'`, values)
  } else {
    await tx.run(`INSERT INTO managed_package_installations (package_kind,scope_type,source,package_code,installation_metadata,installed_at)
      VALUES ('${storage(tx).kind}','system','system',$1,$2::jsonb,$3)`, values)
  }
}

export type SystemSkillService = Pick<SystemSkills, 'list' | 'put' | 'remove' | 'files'>

export class SystemSkills {
  constructor(private readonly database: Database, private readonly sync?: SkillInstallSync,
    private readonly kind: PackageKind = 'skill') {}

  private transaction<T>(actor: Actor, action: (tx: Transaction) => Promise<T>) {
    return withAuditUser(actor.userId, () => this.database.transaction(async tx => {
      await requirePlatformAdmin(tx, actor)
      return action(packageTransaction(tx, this.kind))
    }))
  }

  list(actor: Actor, query: SystemSkillQuery) {
    return this.transaction(actor, tx => systemSkillDirectory(tx, query))
  }

  private repository(tx: Transaction, external: boolean) {
    if (!this.sync) throw new ServiceError('CAPABILITY_UNAVAILABLE', 503)
    return this.sync.systemRepository(tx, external)
  }

  async files(actor: Actor, query: FileQuery) {
    const { selection, git } = await this.transaction(actor, async tx => {
      const selection = await installedSelection(tx, query)
      return { selection, git: await this.repository(tx, selection.candidate.sourceType === 'repository') }
    })
    const { files } = await readFiles(git, this.kind, selection)
    await this.transaction(actor, async tx => {
      const latest = await installedSelection(tx, query)
      if (!isDeepStrictEqual(selection, latest)) throw changed()
      // External pins use the local mirror and remain readable after delisting.
      if (latest.candidate.sourceType === 'official' && remoteOf(await this.repository(tx, false)) !== remoteOf(git)) throw changed()
    })
    return files
  }

  private async plan(tx: Transaction, input: SystemSkillPut) {
    await lockInstallCatalog(tx)
    const selection = await systemSkillCandidate(tx, input.candidate.itemId, true)
    if (selection?.skillCode !== input.skillCode || !isDeepStrictEqual(selection.candidate, input.candidate)) throw changed()
    const slot = await currentSlot(tx, input)
    // An intervening install and uninstall leaves no active row. Its cleanup job
    // still identifies the change and prevents a delayed write from reviving it.
    const path = systemSkillPath(input.candidate.sourceCode, input.skillCode, input.candidate.version)
    const [cleanup] = await tx.rows<{ latest: string | number | null; busy: number | null }>(`
      SELECT MAX(id) AS latest, MAX(CASE WHEN status='pending' AND old_path=$2 THEN 1 ELSE 0 END) AS busy
      FROM package_install_git_operations
      WHERE package_kind='${storage(tx).kind}' AND scope_type='system' AND scope_id='_system' AND kind='cleanup' AND package_code=$1`, [input.skillCode, path])
    if (Number(cleanup?.busy)) throw new ServiceError('SYSTEM_SKILL_CLEANUP_PENDING', 409)
    const git = await this.repository(tx, false)
    return { slot, latest: cleanup?.latest, git, selection, remote: remoteOf(git) }
  }

  async put(actor: Actor, input: SystemSkillPut, requireAdmin: () => Promise<void>) {
    const { skillCode, candidate } = input
    const initial = await this.transaction(actor, async tx => {
      const plan = await this.plan(tx, input)
      const source = candidate.sourceType === 'repository' ? await this.repository(tx, true) : plan.git
      return { ...plan, source }
    })
    // Recheck the selected release and vacant target before every push and again before activation.
    const { files, hash } = await readFiles(initial.source, this.kind, initial.selection)
    const path = systemSkillPath(candidate.sourceCode, skillCode, candidate.version)
    const metadata = systemPackageMetadata(this.kind).parse({ ...candidate, pathLayout: 'source', revision: randomUUID(), contentHash: hash,
      ...(this.kind === 'plugin' && candidate.sourceType === 'repository' && { installedRepository: 'official' }),
      ...(initial.selection.pluginId && { pluginId: initial.selection.pluginId }),
      ...(initial.selection.skillId && { skillId: initial.selection.skillId }) })
    const verify = async (tx: Transaction) => {
      const current = await this.plan(tx, input)
      if (!isDeepStrictEqual(current.slot, initial.slot) || current.latest !== initial.latest || current.remote !== initial.remote
        || !isDeepStrictEqual(current.selection, initial.selection)) throw changed()
    }
    await requireAdmin()
    const write = await this.transaction(actor, async tx => {
      await verify(tx)
      return beginSystemWrite(tx, actor.userId, skillCode, metadata, initial.git)
    })
    const beforePush = async (tree?: string) => {
      await requireAdmin()
      await this.transaction(actor, async tx => {
        await verify(tx)
        await markSystemPush(tx, write, tree)
      })
    }
    let pushed = false
    let cleanup: string | undefined
    try {
      await initial.git.ensureInstalled(path, files, this.kind, beforePush, 'reclaim-system')
      pushed = true
      await requireAdmin()
      cleanup = await this.transaction(actor, async tx => {
        await verify(tx)
        await finishSystemWrite(tx, write)
        await save(tx, initial.slot, skillCode, metadata)
        await markSystemResourceChange(tx, this.kind)
        if (initial.slot?.pin) return enqueueSystemCleanup(tx, actor.userId, skillCode, initial.slot.pin)
      })
    } catch (error) {
      // Recording compensation does not depend on current credentials or admin access.
      const compensate = await withAuditUser(actor.userId, () => this.database.transaction(async raw => {
        const tx = packageTransaction(raw, this.kind)
        await lockInstallCatalog(tx)
        return retireSystemWrite(tx, write.id, write.token, pushed)
      }))
      if (compensate) await this.cleanRetiredVersion(write.id)
      throw pushed ? error : publicFailure(error, this.kind)
    }
    this.sync?.refreshSystemCheckout()
    if (cleanup) await this.cleanRetiredVersion(cleanup)
  }

  async remove(actor: Actor, input: SystemSkillDelete) {
    const cleanup = await this.transaction(actor, async tx => {
      await lockInstallCatalog(tx)
      const slot = await currentSlot(tx, input)
      if (!slot?.pin) throw changed()
      await tx.run(`DELETE FROM managed_package_installations WHERE package_kind='${storage(tx).kind}' AND scope_type='system' AND id=CAST($1 AS BIGINT)`, [slot.id])
      await markSystemResourceChange(tx, this.kind)
      return enqueueSystemCleanup(tx, actor.userId, input.skillCode, slot.pin)
    })
    await this.cleanRetiredVersion(cleanup)
  }

  private async cleanRetiredVersion(id: string) {
    // Activation is committed. Recovery retries any unfinished job, including after restart.
    try { await this.sync?.run(id) }
    catch { return }
  }
}
