import { managedSkillCommitSchema, type RepositorySkillInstallation } from '@agent-server/protocol'
import { packageTransaction, storage, type PackageKind } from '../../modules/managed-skills/records.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { RepositorySkillInstallations, RepositorySkillPackage } from '../../modules/marketplace/marketplace-repository.js'
import type { Database, Transaction } from './database.js'
import { checkAccess, StoreError } from './model.js'
import { requireProjectSkillStorageOwner } from './project-skill-owner.js'
import { getGitOperation, latestGitOperationId, lockInstallCatalog } from './skill-install-git-operations.js'
import { scopeFields } from '../../modules/managed-skills/install-state.js'
import type { InstallationMetadata } from '../../modules/managed-skills/install-source.js'
import type { SkillInstallSync } from '../../modules/managed-skills/install-sync.js'
import { repositorySkillKey, requireMarketItemId, resolveMarketItemId } from './market-item-identity.js'

type PublishedSkill = (tx: Transaction, id: string) => Promise<RepositorySkillPackage>
type InstallRow = {
  repository_item_id: number | string; installation_metadata: InstallationMetadata; skill_code: string
  version_number: number; latest_version: number | null; source_commit: string; installed_at: Date
  project_id: number | string | null; project_name?: string
}

function installationQuery(tx: Transaction) {
  const { installations, code, kind } = storage(tx)
  const join = `FROM ${installations} i
  LEFT JOIN market_items m ON m.id=i.repository_item_id AND m.status='published'
    AND m.kind='${kind}' AND m.source_type='repository' AND m.${code}=i.${code}
    AND m.sync_managed AND m.market_commit IS NOT NULL AND m.content_hash IS NOT NULL
  LEFT JOIN market_sources s ON s.source_code=m.source_code AND s.enabled`
  const fields = `i.repository_item_id, i.installation_metadata, i.${code} AS skill_code, i.source_commit,
  i.version_number, i.installed_at, i.project_id, CASE WHEN s.source_code IS NOT NULL THEN m.version_number END AS latest_version`
  return { installationJoin: join, installationFields: fields }
}

function installation(row: InstallRow): RepositorySkillInstallation {
  const { sourceCode, sourceName, title, summary, authorName, pluginSkills } = row.installation_metadata
  return {
    ...(pluginSkills && { pluginSkills }),
    itemId: String(row.repository_item_id), title, summary, authorName, sourceCode, sourceName,
    commit: row.source_commit, version: row.version_number, installedAt: row.installed_at.toISOString(),
    ...(row.latest_version ? { latestVersion: row.latest_version } : {}),
    ...(row.project_id !== null ? { projectId: String(row.project_id), projectName: row.project_name } : {}),
  }
}

async function authorize(tx: Transaction, actor: Actor, projectId?: string) {
  if (projectId) {
    const rows = await tx.rows(`SELECT 1 FROM projects WHERE id = CAST($1 AS BIGINT)
      AND owner_user_id = $2 AND removed_at IS NULL AND personal_owner_id IS NULL FOR SHARE`,
    [projectId, actor.userId])
    if (!rows.length) throw new StoreError('FORBIDDEN', 403)
  }
  await checkAccess(tx, actor, projectId ?? null)
}

function selectedRow(tx: Transaction, actor: Actor, id: string, projectId?: string) {
  const { installationFields, installationJoin } = installationQuery(tx)
  const scope = projectId ? 'i.project_id=CAST($1 AS BIGINT)' : 'i.user_id=$1'
  return tx.rows<InstallRow>(`SELECT ${installationFields} ${installationJoin}
    WHERE ${scope} AND i.repository_item_id=CAST($2 AS BIGINT)`, [projectId ?? actor.userId, id])
}

async function internalVersion(tx: Transaction, { item, source }: RepositorySkillPackage) {
  const [row] = await tx.rows<{ version_number: number; market_commit: string; content_hash: string }>(
    `SELECT version_number, market_commit, content_hash FROM market_items
      WHERE id=CAST($1 AS BIGINT) AND sync_managed AND status='published' AND source_type='repository' AND kind=$2`, [item.id, storage(tx).kind])
  const skillCode = item.kind === 'plugin' ? item.pluginCode : item.skillCode
  if (!row || !skillCode || !Number.isInteger(row.version_number) || row.version_number < 1
    || !managedSkillCommitSchema.safeParse(row.market_commit).success || !/^[a-f0-9]{64}$/.test(row.content_hash)) {
    throw new StoreError('MARKET_SKILL_NOT_SYNCED', 409)
  }
  const metadata: InstallationMetadata = {
    sourceCode: source.sourceCode, sourceName: source.name, title: item.title,
    summary: item.summary, authorName: item.authorName, contentHash: row.content_hash,
  }
  return { metadata, skillCode, commit: row.market_commit, version: row.version_number }
}

function requireReviewedVersion(version: number | null, expected?: number) {
  if (expected !== undefined && version !== expected) throw new StoreError('MARKET_ITEM_CHANGED', 409)
}

export class RepositorySkillInstallationQueries implements RepositorySkillInstallations {
  constructor(private readonly database: Database, private readonly published: PublishedSkill, private readonly sync?: SkillInstallSync,
    private readonly kind: PackageKind = 'skill') {}

  private transaction<T>(operation: (tx: Transaction) => Promise<T>) {
    return this.database.transaction(tx => operation(packageTransaction(tx, this.kind)))
  }

  private coordinator() {
    if (!this.sync) throw new StoreError('SKILL_GIT_UNAVAILABLE', 503)
    return this.sync
  }

  private async location(tx: Transaction, actor: Actor, id: string, projectId?: string) {
    const ownerUserId = projectId ? await requireProjectSkillStorageOwner(tx, actor, projectId) : actor.userId
    return { ownerUserId, projectId, skillKey: await repositorySkillKey(tx, id) }
  }

  list(actor: Actor, scope: 'user' | 'project', projectId?: string) {
    return this.transaction(async tx => {
      await authorize(tx, actor, projectId)
      const { installationFields, installationJoin } = installationQuery(tx)
      if (scope === 'user') {
        const rows = await tx.rows<InstallRow>(`SELECT ${installationFields} ${installationJoin}
          WHERE i.user_id=$1 AND i.source='repository' ORDER BY i.installed_at DESC, i.repository_item_id`, [actor.userId])
        return rows.map(installation)
      }
      const rows = await tx.rows<InstallRow>(`SELECT ${installationFields}, p.name AS project_name ${installationJoin}
        JOIN projects p ON p.id = i.project_id
        WHERE p.owner_user_id = $1 AND i.source='repository'
          AND p.removed_at IS NULL AND p.personal_owner_id IS NULL
          AND ($2::bigint IS NULL OR i.project_id = CAST($2 AS BIGINT))
        ORDER BY i.installed_at DESC, i.repository_item_id, p.id`, [actor.userId, projectId ?? null])
      return rows.map(installation)
    })
  }

  install(actor: Actor, id: string, projectId?: string, replacementToken?: string, expectedVersion?: number) {
    return this.installPublished(actor, id, projectId, false, replacementToken, expectedVersion)
  }

  refresh(actor: Actor, id: string, projectId?: string, replacementToken?: string, expectedVersion?: number) {
    return this.installPublished(actor, id, projectId, true, replacementToken, expectedVersion)
  }

  private async installPublished(actor: Actor, reference: string, projectId: string | undefined, refresh: boolean,
    replacementToken?: string, expectedVersion?: number) {
    const sync = this.coordinator()
    const result = await this.transaction(async tx => {
      await lockInstallCatalog(tx)
      await authorize(tx, actor, projectId)
      const id = await requireMarketItemId(tx, reference)
      const location = await this.location(tx, actor, id, projectId)
      const published = await internalVersion(tx, await this.published(tx, id))
      requireReviewedVersion(published.version, expectedVersion)
      const [original] = await selectedRow(tx, actor, id, projectId)
      if (refresh && !original) throw new StoreError('NOT_FOUND', 404)
      if (original && original.skill_code !== published.skillCode) throw new StoreError('SKILL_INSTALL_CODE_CHANGED', 409)
      const generation = await latestGitOperationId(tx, scopeFields(location))
      const pending = generation && await getGitOperation(tx, generation)
      if (pending && pending.kind === 'install' && pending.status === 'pending' && pending.sourceCommit
        && (!refresh || (pending.versionNumber === published.version && pending.sourceCommit === published.commit))) {
        requireReviewedVersion(pending.versionNumber, expectedVersion)
        return { id, operationId: pending.id, commit: pending.sourceCommit, version: pending.versionNumber }
      }
      // A repeated install keeps the chosen version. Only refresh advances an existing pin.
      const current = !refresh && original
      const commit = current ? current.source_commit : published.commit
      const version = current ? current.version_number : published.version
      requireReviewedVersion(version, expectedVersion)
      const metadata = current ? current.installation_metadata
        : await this.installedMetadata(tx, published.skillCode, published.commit, published.metadata)
      const operationId = await sync.planInstall(tx, location, { source: 'repository', commit, version },
        { skillCode: published.skillCode, replacementToken, metadata })
      return { id, operationId, commit, version }
    })
    await sync.run(result.operationId)
    return this.transaction(async tx => {
      await authorize(tx, actor, projectId)
      const [row] = await selectedRow(tx, actor, result.id, projectId)
      if (!row || row.source_commit !== result.commit || row.version_number !== result.version) {
        throw new StoreError('MARKET_INSTALLATION_CHANGED', 409)
      }
      return installation(row)
    })
  }

  private async installedMetadata(tx: Transaction, code: string, commit: string, metadata: InstallationMetadata) {
    if (this.kind !== 'plugin') return metadata
    const { files } = await this.coordinator().readExternal(tx, metadata.sourceCode, code, commit, true)
    const pluginSkills = files.flatMap(({ path }) => {
      const match = /^skills\/([^/]+)\/SKILL\.md$/.exec(path)
      return match ? [{ id: match[1]!, path }] : []
    })
    return { ...metadata, pluginSkills }
  }

  sources(actor: Actor, reference: string, projectId?: string) {
    return this.transaction(async tx => {
      await authorize(tx, actor, projectId)
      const id = await requireMarketItemId(tx, reference)
      const [row] = await selectedRow(tx, actor, id, projectId)
      if (!row) throw new StoreError('NOT_FOUND', 404)
      return this.coordinator().readExternal(tx, row.installation_metadata.sourceCode, row.skill_code, row.source_commit)
    })
  }

  async uninstall(actor: Actor, reference: string, projectId?: string, expectedCommit?: string) {
    const result = await this.transaction(async tx => {
      await lockInstallCatalog(tx)
      await authorize(tx, actor, projectId)
      const id = await resolveMarketItemId(tx, reference)
      if (!id) return
      const [card] = await tx.rows(`SELECT 1 FROM market_items WHERE id = CAST($1 AS BIGINT)
        AND kind = $2 AND source_type = 'repository'`, [id, this.kind])
      if (!card) return
      if (expectedCommit) {
        const [installed] = await selectedRow(tx, actor, id, projectId)
        if (installed?.source_commit !== expectedCommit) throw new StoreError('MARKET_INSTALLATION_CHANGED', 409)
      }
      const location = await this.location(tx, actor, id, projectId)
      return { id, operationId: await this.coordinator().planRemove(tx, location) }
    })
    if (!result) return reference
    await this.coordinator().run(result.operationId)
    return result.id
  }
}
