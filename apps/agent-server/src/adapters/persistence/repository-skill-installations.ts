import type { ManagedSkillSources, RepositorySkillInstallation } from '@agent-server/protocol'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { repositorySkillDirectory } from '../../modules/marketplace/links.js'
import type { LoadRepositorySkill, RepositorySkillInstallations, RepositorySkillPackage } from '../../modules/marketplace/marketplace-repository.js'
import type { Database, Transaction } from './database.js'
import { checkAccess, StoreError } from './model.js'
import { requireProjectSkillStorageOwner } from './project-skill-owner.js'
import { getGitOperation, latestGitOperationId, lockInstallWorkspace } from './skill-install-git-operations.js'
import { scopeFields } from '../../modules/managed-skills/install-state.js'
import type { SkillInstallSync } from '../../modules/managed-skills/install-sync.js'
import { repositorySkillKey, requireMarketItemId, resolveMarketItemId } from './market-item-identity.js'

type PublishedSkill = (tx: Transaction, workspaceId: string, id: string) => Promise<RepositorySkillPackage>
type InstallRow = {
  item_id: number | string; source_code: string; source_name: string; name: string; summary: string; author_name: string | null;
  installation_id: number | string; updated_at: Date; commit_sha: string; installed_at: Date; project_id: number | string | null; project_name?: string;
}

const snapshotJoin = `FROM managed_skill_installations i JOIN repository_skill_snapshots s
  ON (s.workspace_id, s.item_id, s.commit_sha) = (i.workspace_id, i.repository_item_id, i.source_commit)`
const installationFields = 'i.id AS installation_id, i.updated_at, s.item_id, s.source_code, s.source_name, s.name, s.summary, s.author_name, s.commit_sha, i.installed_at, i.project_id'

function installation(row: InstallRow): RepositorySkillInstallation {
  return {
    itemId: String(row.item_id), title: row.name, summary: row.summary, authorName: row.author_name,
    sourceCode: row.source_code, sourceName: row.source_name, commit: row.commit_sha, installedAt: row.installed_at.toISOString(),
    ...(row.project_id !== null ? { projectId: String(row.project_id), projectName: row.project_name } : {}),
  }
}

async function authorize(tx: Transaction, actor: Actor, projectId?: string) {
  if (projectId) {
    const rows = await tx.rows(`SELECT 1 FROM projects WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)
      AND owner_user_id = $3 AND removed_at IS NULL AND personal_owner_id IS NULL FOR SHARE`,
    [actor.workspaceId, projectId, actor.userId])
    if (!rows.length) throw new StoreError('FORBIDDEN', 403)
  }
  await checkAccess(tx, actor, projectId ?? null)
}

function target(actor: Actor, projectId?: string) {
  return projectId ? { column: 'project_id', parameter: 'CAST($2 AS BIGINT)', value: projectId }
    : { column: 'user_id', parameter: '$2', value: actor.userId }
}

function selectedRow(tx: Transaction, actor: Actor, id: string, projectId?: string) {
  const owner = target(actor, projectId)
  return tx.rows<InstallRow>(`SELECT ${installationFields} ${snapshotJoin} WHERE i.workspace_id = $1
    AND i.${owner.column} = ${owner.parameter} AND i.repository_item_id = CAST($3 AS BIGINT) FOR UPDATE OF i`, [actor.workspaceId, owner.value, id])
}

function sameLocation(a: RepositorySkillPackage, b: RepositorySkillPackage) {
  return a.source.sourceCode === b.source.sourceCode && a.source.repoUrl === b.source.repoUrl
    && a.source.gitProvider === b.source.gitProvider && a.source.defaultBranch === b.source.defaultBranch
    && repositorySkillDirectory(a.item) === repositorySkillDirectory(b.item)
    && a.item.repoRefType === b.item.repoRefType && a.item.repoRef === b.item.repoRef
}

function sameDirectory(left: ManagedSkillSources, right: ManagedSkillSources) {
  if (left.files.length !== right.files.length || left.directories.length !== right.directories.length) return false
  const directories = new Set(left.directories)
  if (right.directories.some(path => !directories.has(path))) return false
  const files = new Map(left.files.map(file => [file.path, file]))
  return right.files.every(file => {
    const other = files.get(file.path)
    return other !== undefined && other.content === file.content && Boolean(other.executable) === Boolean(file.executable)
  })
}

async function readSnapshot(tx: Transaction, workspaceId: string, id: string, commit: string) {
  const [row] = await tx.rows<{ sources: ManagedSkillSources }>(`SELECT sources FROM repository_skill_snapshots
    WHERE (workspace_id, item_id, commit_sha) = ($1, CAST($2 AS BIGINT), $3)`, [workspaceId, id, commit])
  if (!row) throw new StoreError('NOT_FOUND', 404)
  return row.sources
}

async function snapshot(tx: Transaction, workspaceId: string, { item, source }: RepositorySkillPackage,
  files: ManagedSkillSources & { commit: string }) {
  const added = await tx.run(`INSERT INTO repository_skill_snapshots
    (workspace_id, item_id, commit_sha, name, summary, author_name, source_name, source_code, sources)
    VALUES ($1, CAST($2 AS BIGINT), $3, $4, $5, $6, $7, $8, $9::jsonb)
    ON CONFLICT (workspace_id, item_id, commit_sha) DO NOTHING`,
  [workspaceId, item.id, files.commit, item.title, item.summary, item.authorName, source.name, source.sourceCode, JSON.stringify(files)])
  if (added) return
  // A card may be retargeted to another directory within the same Git commit.
  const existing = await readSnapshot(tx, workspaceId, item.id, files.commit)
  if (!sameDirectory(existing, files)) throw new StoreError('MARKET_SNAPSHOT_CONFLICT', 409)
}

export class RepositorySkillInstallationQueries implements RepositorySkillInstallations {
  constructor(private readonly database: Database, private readonly published: PublishedSkill, private readonly sync?: SkillInstallSync) {}

  private coordinator() {
    if (!this.sync) throw new StoreError('SKILL_GIT_UNAVAILABLE', 503)
    return this.sync
  }

  private async location(tx: Transaction, actor: Actor, id: string, projectId?: string) {
    const ownerUserId = projectId ? await requireProjectSkillStorageOwner(tx, actor, projectId) : actor.userId
    return { workspaceId: actor.workspaceId, ownerUserId, projectId, skillKey: await repositorySkillKey(tx, actor.workspaceId, id) }
  }

  list(actor: Actor, scope: 'user' | 'project', projectId?: string) {
    return this.database.transaction(async tx => {
      await authorize(tx, actor, projectId)
      if (scope === 'user') {
        const rows = await tx.rows<InstallRow>(`SELECT ${installationFields} ${snapshotJoin}
          WHERE i.workspace_id = $1 AND i.user_id = $2 ORDER BY i.installed_at DESC, s.item_id`, [actor.workspaceId, actor.userId])
        return rows.map(installation)
      }
      const rows = await tx.rows<InstallRow>(`SELECT ${installationFields}, p.name AS project_name ${snapshotJoin}
        JOIN projects p ON (p.workspace_id, p.id) = (i.workspace_id, i.project_id)
        WHERE i.workspace_id = $1 AND p.owner_user_id = $2
          AND p.removed_at IS NULL AND p.personal_owner_id IS NULL
          AND ($3::bigint IS NULL OR i.project_id = CAST($3 AS BIGINT))
        ORDER BY i.installed_at DESC, s.item_id, p.id`, [actor.workspaceId, actor.userId, projectId ?? null])
      return rows.map(installation)
    })
  }

  install(actor: Actor, id: string, projectId: string | undefined, load: LoadRepositorySkill) {
    return this.installFromSnapshot(actor, id, projectId, load, false)
  }

  refresh(actor: Actor, id: string, projectId: string | undefined, load: LoadRepositorySkill) {
    return this.installFromSnapshot(actor, id, projectId, load, true)
  }

  private prepareDownload(actor: Actor, reference: string, projectId: string | undefined, refresh: boolean) {
    return this.database.transaction(async tx => {
      // Use the same lock order as the worker and project removal across server instances.
      await lockInstallWorkspace(tx, actor.workspaceId)
      await authorize(tx, actor, projectId)
      const id = await requireMarketItemId(tx, actor.workspaceId, reference)
      const location = await this.location(tx, actor, id, projectId)
      const origin = await this.published(tx, actor.workspaceId, id)
      const [original] = await selectedRow(tx, actor, id, projectId)
      if (refresh && !original) throw new StoreError('NOT_FOUND', 404)
      const generation = await latestGitOperationId(tx, scopeFields(location))
      const latest = generation ? await getGitOperation(tx, generation) : undefined
      // A retry can finish the durable pin even if the external service is now offline.
      if (latest?.kind === 'install' && latest.status === 'pending' && latest.sourceCommit) {
        return { id, resume: { operationId: latest.id, commit: latest.sourceCommit } }
      }
      if (!refresh && original) {
        if (latest?.kind === 'install' && latest.status === 'complete' && latest.sourceCommit === original.commit_sha) return { id, existing: original }
        // v51 installations may have been created before the installed branch existed.
        const operationId = await this.coordinator().planInstall(tx, location, { source: 'repository',
          commit: original.commit_sha, version: null, requestId: null })
        return { id, resume: { operationId, commit: original.commit_sha } }
      }
      return { id, origin, original, generation }
    })
  }

  private async installFromSnapshot(actor: Actor, reference: string, projectId: string | undefined, load: LoadRepositorySkill, refresh: boolean) {
    const prepared = await this.prepareDownload(actor, reference, projectId, refresh)
    const { id } = prepared
    const sync = this.coordinator()
    if (prepared.resume) return this.complete(actor, id, projectId, prepared.resume.operationId, prepared.resume.commit)
    if (prepared.existing) return installation(prepared.existing)
    const { origin, original, generation } = prepared

    // Release all locks while the upstream is contacted. An uninstall may cancel an in-flight first install.
    const files = await load(origin)
    const result = await this.database.transaction(async tx => {
      await lockInstallWorkspace(tx, actor.workspaceId)
      await authorize(tx, actor, projectId)
      const location = await this.location(tx, actor, id, projectId)
      const current = await this.published(tx, actor.workspaceId, id)
      if (!sameLocation(current, origin)) throw new StoreError('MARKET_ITEM_CHANGED', 409)
      const [row] = await selectedRow(tx, actor, id, projectId)
      if (!refresh && row) return { row }
      if (original && row?.installation_id === original.installation_id && row.commit_sha !== original.commit_sha) return { row }
      const newer = await latestGitOperationId(tx, scopeFields(location))
      if (generation !== newer) {
        const intent = newer && await getGitOperation(tx, newer)
        if (intent && intent.kind === 'install' && intent.status === 'pending' && intent.sourceCommit === files.commit) {
          return { operationId: intent.id }
        }
        throw new StoreError('MARKET_INSTALLATION_CHANGED', 409)
      }
      if (refresh) {
        if (!original || !row || original.installation_id !== row.installation_id) throw new StoreError('MARKET_INSTALLATION_CHANGED', 409)
        const prior = await readSnapshot(tx, actor.workspaceId, id, row.commit_sha)
        if (sameDirectory(prior, files)) return { row }
      }
      await snapshot(tx, actor.workspaceId, current, files)
      const operationId = await sync.planInstall(tx, location, { source: 'repository', commit: files.commit, version: null, requestId: null })
      return { operationId }
    })
    if (result.row) return installation(result.row)
    return this.complete(actor, id, projectId, result.operationId, files.commit)
  }

  private async complete(actor: Actor, id: string, projectId: string | undefined, operationId: string, commit: string) {
    await this.coordinator().run(operationId)
    return this.database.transaction(async tx => {
      await authorize(tx, actor, projectId)
      const [row] = await selectedRow(tx, actor, id, projectId)
      if (!row || row.commit_sha !== commit) throw new StoreError('MARKET_INSTALLATION_CHANGED', 409)
      return installation(row)
    })
  }

  sources(actor: Actor, reference: string, projectId?: string) {
    return this.database.transaction(async tx => {
      await authorize(tx, actor, projectId)
      const id = await requireMarketItemId(tx, actor.workspaceId, reference)
      const owner = target(actor, projectId)
      const [row] = await tx.rows<{ sources: ManagedSkillSources }>(`SELECT s.sources ${snapshotJoin}
        WHERE i.workspace_id = $1 AND i.${owner.column} = ${owner.parameter} AND i.repository_item_id = CAST($3 AS BIGINT)`, [actor.workspaceId, owner.value, id])
      if (!row) throw new StoreError('NOT_FOUND', 404)
      return row.sources
    })
  }

  async uninstall(actor: Actor, reference: string, projectId?: string) {
    const result = await this.database.transaction(async tx => {
      await lockInstallWorkspace(tx, actor.workspaceId)
      await authorize(tx, actor, projectId)
      const id = await resolveMarketItemId(tx, actor.workspaceId, reference)
      if (!id) return
      const [card] = await tx.rows(`SELECT 1 FROM market_items WHERE workspace_id = $1 AND id = CAST($2 AS BIGINT)
        AND kind = 'skill' AND source_type = 'repository'`, [actor.workspaceId, id])
      if (!card) return
      const location = await this.location(tx, actor, id, projectId)
      return { id, operationId: await this.coordinator().planRemove(tx, location) }
    })
    if (!result) return reference
    await this.coordinator().run(result.operationId)
    return result.id
  }
}
