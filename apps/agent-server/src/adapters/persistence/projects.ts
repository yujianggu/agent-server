import { packageTransaction } from '../../modules/managed-skills/records.js'
import type { CreateProjectInput, ProjectDetail, ProjectSummary } from '@agent-server/protocol'
import type { LibrarySource } from '../../modules/attachments/ports/attachment-service.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { ProjectRepository } from '../../modules/projects/ports/project-repository.js'
import type { Database, Transaction } from './database.js'
import { claimRequest, recordRequest, requestKey } from './idempotency.js'
import { directoryNameKey } from './directory-names.js'
import { checkAccess, conversationJoins, lockActiveProject, StoreError, visiblePredicate } from './model.js'
import { ensurePersonalProject } from './personal-project.js'
import { insertWithIdentity, type IdentityRow } from './generated-identity.js'
import { resolveLibraryReference } from './library-identity.js'
import { lockInstallCatalog } from './skill-install-git-operations.js'
import { planProjectSkillRemoval, type SkillInstallSync } from '../../modules/managed-skills/install-sync.js'
import { markResourceChange } from '../../modules/managed-skills/resource-changes.js'

type ProjectRow = IdentityRow & {
  name: string
  icon: string | null
  description: string
  role: ProjectSummary['role']
  pinned: boolean
}

const visibleProjects = `
  SELECT p.id, p.name, p.icon, p.description, 'owner' AS role, pin.user_id IS NOT NULL AS pinned
  FROM projects p
  JOIN users u ON u.user_id = p.owner_user_id AND u.active
  LEFT JOIN project_pins pin
    ON (pin.project_id, pin.user_id) = (p.id, p.owner_user_id)
  WHERE p.owner_user_id = $1 AND p.removed_at IS NULL AND p.personal_owner_id IS NULL
`

function summary({ icon, id, ...project }: ProjectRow): ProjectSummary {
  return { id: String(id), ...project, ...(icon === null ? {} : { icon }) }
}

async function projectSummary(tx: Transaction, actor: Actor, id: string): Promise<ProjectSummary> {
  const [row] = await tx.rows<ProjectRow>(visibleProjects + ' AND p.id = CAST($2 AS BIGINT)', [actor.userId, id])
  if (!row) throw new StoreError('FORBIDDEN', 403)
  return summary(row)
}

export class ProjectQueries implements ProjectRepository {
  constructor(private readonly database: Database, private readonly installedSync?: Pick<SkillInstallSync, 'removeProject' | 'run'>,
    private readonly pluginSync?: Pick<SkillInstallSync, 'removeProject' | 'run'>) {}

  list(actor: Actor): Promise<ProjectSummary[]> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      const rows = await tx.rows<ProjectRow>(visibleProjects + ' ORDER BY (p.created_at IS NULL), p.created_at DESC, p.name, p.id', [
        actor.userId,
      ])
      return rows.map(summary)
    })
  }

  detail(actor: Actor, id: string): Promise<ProjectDetail> {
    return this.database.transaction(async (tx) => {
      const project = await projectSummary(tx, actor, id)
      const [discussion] = await tx.rows<Omit<NonNullable<ProjectDetail['latestDiscussion']>, 'id'> & IdentityRow>(`
        SELECT c.id, c.title, (
          SELECT body FROM messages
          WHERE conversation_id = c.id AND role = 'user'
          ORDER BY message_seq DESC LIMIT 1
        ) AS question
        FROM conversations c ${conversationJoins}
        WHERE ${visiblePredicate} AND c.project_id = CAST($2 AS BIGINT) AND s.archived_at IS NULL
        ORDER BY c.last_activity_at DESC, c.id DESC LIMIT 1
      `, [actor.userId, id])
      return { ...project, latestDiscussion: discussion ? { ...discussion, id: String(discussion.id) } : null }
    })
  }

  create(actor: Actor, key: string, input: CreateProjectInput): Promise<ProjectSummary> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      const identity = requestKey(actor, 'projects', 'create-project', key)
      const replay = await claimRequest<{ projectId: string }>(tx, identity, input)
      if (replay) return projectSummary(tx, actor, replay.projectId)
      const id = await insertWithIdentity(tx, `
        INSERT INTO projects (name, description, icon, owner_user_id, directory_owner_id, directory_name_key)
        VALUES ($1, $2, $3, $4, $4, $5)
        ON CONFLICT (directory_owner_id, directory_name_key) DO NOTHING
      `, [input.name, input.description, input.icon, actor.userId, directoryNameKey(input.name)])
      if (id === null) throw new StoreError('PROJECT_NAME_TAKEN', 409)
      await recordRequest(tx, identity, { projectId: id })
      return projectSummary(tx, actor, id)
    })
  }

  async remove(actor: Actor, id: string): Promise<void> {
    const sync = this.installedSync
    const plugins = this.pluginSync
    const operations = await this.database.transaction(async (tx) => {
      await lockInstallCatalog(tx)
      await checkAccess(tx, actor, null)
      const scope = [id]
      const [project] = await tx.rows<{ removed_at: Date | null }>(`
        SELECT p.removed_at FROM projects p
        WHERE p.id = CAST($1 AS BIGINT) AND p.personal_owner_id IS NULL
          AND p.owner_user_id = $2
        FOR NO KEY UPDATE OF p
      `, [...scope, actor.userId])
      if (!project) throw new StoreError('FORBIDDEN', 403)
      if (project.removed_at) return []
      // Keep the original directory binding for the owner's chat history moved to the personal list.
      const personalProjectId = await ensurePersonalProject(tx, actor)
      await tx.run(`
        UPDATE conversations SET removed_project_id = CAST($1 AS BIGINT), project_id = CAST($3 AS BIGINT)
        WHERE project_id = CAST($1 AS BIGINT) AND owner_id = $2
      `, [...scope, actor.userId, personalProjectId])
      // Record cleanup while project ownership and effective installs are still available.
      const removeSkills = sync?.removeProject ?? planProjectSkillRemoval
      const queued = await removeSkills(tx, id)
      const removePlugins = plugins?.removeProject ?? planProjectSkillRemoval
      const pluginQueue = await removePlugins(packageTransaction(tx, 'plugin'), id)
      const removeInstallations = 'DELETE FROM managed_package_installations WHERE package_kind = $1 AND project_id = CAST($2 AS BIGINT)'
      for (const kind of ['skill', 'plugin'] as const) {
        const removed = await tx.run(removeInstallations, [kind, id])
        if (removed) await markResourceChange(tx, actor.userId, kind)
      }
      const removedAt = tx.engine === 'postgres' ? "(clock_timestamp() AT TIME ZONE 'UTC')" : 'clock_timestamp()'
      await tx.rows(`
        UPDATE projects SET removed_at = ${removedAt}, directory_name_key = NULL WHERE id = CAST($1 AS BIGINT)
      `, scope)
      return [...queued.map(op => () => sync?.run(op)), ...pluginQueue.map(op => () => plugins?.run(op))]
    })
    // removeProject's cleanup is durable. A failed Git attempt is retried on recovery.
    await Promise.allSettled(operations.map(operation => operation()))
  }

  pin(actor: Actor, id: string, pinned: boolean): Promise<ProjectSummary> {
    return this.database.transaction(async (tx) => {
      await lockActiveProject(tx, actor, id)
      await checkAccess(tx, actor, id)
      const values = [id, actor.userId]
      if (pinned) {
        await tx.rows('INSERT INTO project_pins (project_id, user_id) VALUES (CAST($1 AS BIGINT), $2) ON CONFLICT DO NOTHING', values)
      } else {
        await tx.rows('DELETE FROM project_pins WHERE (project_id, user_id) = (CAST($1 AS BIGINT), $2)', values)
      }
      return projectSummary(tx, actor, id)
    })
  }

  sources(actor: Actor, id: string): Promise<LibrarySource[]> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, id)
      return tx.rows<LibrarySource>(`
        SELECT source_name AS name, source_version AS version FROM project_library_files
        WHERE project_id = CAST($1 AS BIGINT)
      `, [id])
    })
  }

  linkSource(actor: Actor, id: string, source: LibrarySource): Promise<void> {
    return this.database.transaction(async (tx) => {
      await lockActiveProject(tx, actor, id)
      await checkAccess(tx, actor, id)
      await tx.rows(`
        INSERT INTO project_library_files (project_id, source_name, source_version)
        VALUES (CAST($1 AS BIGINT), $2, $3) ON CONFLICT (project_id, source_name) DO UPDATE
        SET source_version = EXCLUDED.source_version
      `, [id, source.name, source.version])
    })
  }

  catalogItemIds(actor: Actor, id: string, itemId?: string): Promise<string[]> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, id)
      let canonicalId: string | null = null
      if (itemId !== undefined) {
        try {
          canonicalId = await resolveLibraryReference(tx, 'item', itemId)
        } catch (error) {
          if (error instanceof StoreError && error.code === 'NOT_FOUND') return []
          throw error
        }
      }
      const items = await tx.rows<{ item_id: string | number }>(`
        SELECT item_id FROM project_catalog_items
        WHERE project_id = CAST($1 AS BIGINT)
          AND (CAST($2 AS BIGINT) IS NULL OR item_id = CAST($2 AS BIGINT))
        ORDER BY item_id
      `, [id, canonicalId])
      return items.map(({ item_id }) => String(item_id))
    })
  }

  linkCatalogItem(actor: Actor, id: string, itemId: string): Promise<void> {
    return this.database.transaction(async (tx) => {
      await lockActiveProject(tx, actor, id)
      await checkAccess(tx, actor, id)
      await tx.rows(`
        INSERT INTO project_catalog_items (project_id, item_id)
        VALUES (CAST($1 AS BIGINT), $2) ON CONFLICT DO NOTHING
      `, [id, itemId])
    })
  }
}
