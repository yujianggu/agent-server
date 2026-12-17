import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { repositorySkillSourcesSchema, systemSkillMetadataSchema, type SystemSkillCandidate,
  type SystemSkillDelete, type SystemSkillMetadata, type SystemSkillPut } from '@agent-server/protocol'
import { withAuditUser } from '../../audit-actor.js'
import { ServiceError } from '../../service-error.js'
import { ManagedSkillGit } from '../../modules/managed-skills/git-repository.js'
import { systemSkillPath } from '../../modules/managed-skills/install-paths.js'
import { marketBranch } from '../../modules/managed-skills/draft-branch.js'
import { managedSkillMarketPath } from '../../modules/managed-skills/package-paths.js'
import { publicFailure, type SkillInstallSync } from '../../modules/managed-skills/install-sync.js'
import { readExternalFiles, type InstalledProjectionGit } from '../../modules/managed-skills/install-source.js'
import { projectedSkillHash, sourceHash } from '../../modules/managed-skills/skill-source-digest.js'
import { validateManagedSkillSource } from '../../modules/managed-skills/validate-source.js'
import { lockInstallCatalog } from './skill-install-git-operations.js'
import { systemSkillCandidate, systemSkillDirectory, type SystemSkillQuery } from './system-skill-directory.js'
import { requirePlatformAdmin } from './market.js'
import { systemRevision } from '../../modules/managed-skills/resource-changes.js'
import type { Database, Transaction } from './database.js'
import type { Actor } from './model.js'

type Selection = { skillCode: string; candidate: SystemSkillCandidate; skillId?: string; contentHash?: string }
type FileQuery = { revision: string } | { itemId: string; commit: string }
const changed = () => new ServiceError('MARKET_INSTALLATION_CHANGED', 409)

async function installedSelection(tx: Transaction, query: FileQuery): Promise<Selection> {
  if ('itemId' in query) {
    const target = await systemSkillCandidate(tx, query.itemId, false)
    if (!target || target.candidate.commit !== query.commit) throw changed()
    return target
  }
  const [row] = await tx.rows<{ skill_code: string; installation_metadata: unknown }>(
    `SELECT skill_code, installation_metadata FROM managed_skill_installations
      WHERE scope_type='system' AND ${systemRevision(tx)}=$1`, [query.revision])
  if (!row) throw changed()
  const pin = systemSkillMetadataSchema.parse(row.installation_metadata)
  return { skillCode: row.skill_code, candidate: pin, contentHash: pin.contentHash }
}

async function readFiles(git: InstalledProjectionGit, { candidate, skillCode, contentHash }: Selection) {
  try {
    const { commit, sourceCode, sourceType } = candidate
    const external = sourceType === 'repository'
    const files = external ? await readExternalFiles(git, sourceCode, skillCode, commit)
      : repositorySkillSourcesSchema.parse(await git.read(marketBranch, managedSkillMarketPath(skillCode), commit))
    if (files.commit !== commit) throw changed()
    if (!external) validateManagedSkillSource(skillCode, files, true)
    const hash = external ? sourceHash(files) : projectedSkillHash(files)
    if (contentHash && contentHash !== hash) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
    return { files, hash }
  } catch (error) {
    throw publicFailure(error)
  }
}

async function currentSlot(tx: Transaction, input: SystemSkillPut | SystemSkillDelete) {
  const [row] = await tx.rows<{ id: string | number; installed_at: Date; installation_metadata: unknown }>(
    `SELECT id, installed_at, installation_metadata FROM managed_skill_installations
      WHERE scope_type='system' AND skill_code=$1 FOR UPDATE`, [input.skillCode])
  const metadata = row?.installation_metadata
  // Historical display-only rows have no executable version to replace.
  const pin = metadata && typeof metadata === 'object' && 'revision' in metadata
    ? systemSkillMetadataSchema.safeParse(metadata) : null
  if (pin && !pin.success) throw changed()
  if ((pin?.data.revision ?? null) !== input.expectedRevision) throw changed()
  if (pin && 'candidate' in input && pin.data.itemId === input.candidate.itemId
    && pin.data.version >= input.candidate.version) throw changed()
  return row ? { id: String(row.id), stamp: row.installed_at.getTime() } : null
}

type Slot = Awaited<ReturnType<typeof currentSlot>>
const nextStamp = (slot: Slot) => new Date(Math.max(Date.now(), (slot?.stamp ?? 0) + 1))

async function save(tx: Transaction, slot: Slot, skillCode: string, metadata: SystemSkillMetadata) {
  const id = slot?.id
  const values = [id ?? skillCode, JSON.stringify(metadata), nextStamp(slot)]
  if (id) {
    await tx.run(`UPDATE managed_skill_installations SET installation_metadata=$2::jsonb, installed_at=$3
      WHERE id=CAST($1 AS BIGINT) AND scope_type='system'`, values)
  } else {
    await tx.run(`INSERT INTO managed_skill_installations (scope_type,source,skill_code,installation_metadata,installed_at)
      VALUES ('system','system',$1,$2::jsonb,$3)`, values)
  }
}

export type SystemSkillService = Pick<SystemSkills, 'list' | 'put' | 'remove' | 'files'>

export class SystemSkills {
  constructor(private readonly database: Database, private readonly sync?: SkillInstallSync) {}

  private transaction<T>(actor: Actor, action: (tx: Transaction) => Promise<T>) {
    return withAuditUser(actor.userId, () => this.database.transaction(async tx => {
      await requirePlatformAdmin(tx, actor)
      return action(tx)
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
    const { files } = await readFiles(git, selection)
    const latest = await this.transaction(actor, tx => installedSelection(tx, query))
    if (!isDeepStrictEqual(selection, latest)) throw changed()
    return files
  }

  private async plan(tx: Transaction, input: SystemSkillPut) {
    await lockInstallCatalog(tx)
    const selection = await systemSkillCandidate(tx, input.candidate.itemId, true)
    if (selection?.skillCode !== input.skillCode || !isDeepStrictEqual(selection.candidate, input.candidate)) throw changed()
    const slot = await currentSlot(tx, input)
    const git = await this.repository(tx, false)
    return { slot, git, selection, remote: git instanceof ManagedSkillGit ? git.remote : null }
  }

  async put(actor: Actor, input: SystemSkillPut, requireAdmin: () => Promise<void>) {
    const { skillCode, candidate } = input
    const initial = await this.transaction(actor, async tx => {
      const plan = await this.plan(tx, input)
      const source = candidate.sourceType === 'repository' ? await this.repository(tx, true) : plan.git
      return { ...plan, source }
    })
    // Git writes are immutable and happen outside DB locks. Only a matching, still
    // authorized selection may become effective after a slow read or concurrent write.
    const { files, hash } = await readFiles(initial.source, initial.selection)
    const path = systemSkillPath(candidate.itemId, skillCode, candidate.version)
    const metadata = systemSkillMetadataSchema.parse({ ...candidate, revision: randomUUID(), contentHash: hash,
      ...(initial.selection.skillId && { skillId: initial.selection.skillId }) })
    const verify = async (tx: Transaction) => {
      const current = await this.plan(tx, input)
      if (!isDeepStrictEqual(current.slot, initial.slot) || current.remote !== initial.remote
        || !isDeepStrictEqual(current.selection, initial.selection)) throw changed()
    }
    const beforePush = async () => {
      await requireAdmin()
      await this.transaction(actor, verify)
    }
    await requireAdmin()
    try { await initial.git.ensureInstalled(path, files, 'skill', beforePush) }
    catch (error) { throw publicFailure(error) }
    await requireAdmin()
    await this.transaction(actor, async tx => {
      await verify(tx)
      await save(tx, initial.slot, skillCode, metadata)
    })
    this.sync?.refreshSystemCheckout()
  }

  remove(actor: Actor, input: SystemSkillDelete) {
    return this.transaction(actor, async tx => {
      await lockInstallCatalog(tx)
      const slot = await currentSlot(tx, input)
      if (!slot) throw changed()
      // A vacant slot is invisible to all inventories. Its advancing stamp fences slow
      // first installs even if an intervening version has already been uninstalled.
      await tx.run(`UPDATE managed_skill_installations SET installation_metadata=NULL, installed_at=$2
        WHERE scope_type='system' AND id=CAST($1 AS BIGINT)`, [slot.id, nextStamp(slot)])
    })
  }
}
