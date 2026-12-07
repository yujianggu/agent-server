import { randomUUID } from 'node:crypto'
import type { CreateProjectInput, ProjectDetail, ProjectMembers, ProjectSummary } from '@agent-server/protocol'
import type { LibrarySource } from '../../modules/attachments/ports/attachment-service.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { ProjectRepository } from '../../modules/projects/ports/project-repository.js'
import type { Database, Transaction } from './database.js'
import { claimRequest, recordRequest, requestKey } from './idempotency.js'
import { directoryNameKey } from './directory-names.js'
import { checkAccess, conversationJoins, lockActiveProject, StoreError, visiblePredicate } from './model.js'
import { ensurePersonalProject } from './personal-project.js'

type ProjectRow = {
  id: string
  name: string
  icon: string | null
  description: string
  role: ProjectSummary['role']
  pinned: boolean
}

const visibleProjects = `
  SELECT p.project_id AS id, p.name, p.icon, p.description, m.role, pin.user_id IS NOT NULL AS pinned
  FROM projects p
  JOIN project_memberships m ON (m.workspace_id, m.project_id) = (p.workspace_id, p.project_id) AND m.active
  JOIN workspace_memberships w ON (w.workspace_id, w.user_id) = (m.workspace_id, m.user_id) AND w.active
  LEFT JOIN project_pins pin
    ON (pin.workspace_id, pin.project_id, pin.user_id) = (m.workspace_id, m.project_id, m.user_id)
  WHERE p.workspace_id = $1 AND m.user_id = $2 AND p.removed_at IS NULL AND p.personal_owner_id IS NULL
`

function summary({ icon, ...project }: ProjectRow): ProjectSummary {
  return { ...project, ...(icon === null ? {} : { icon }) }
}

async function projectSummary(tx: Transaction, actor: Actor, id: string): Promise<ProjectSummary> {
  const [row] = await tx.rows<ProjectRow>(visibleProjects + ' AND p.project_id = $3', [actor.workspaceId, actor.userId, id])
  if (!row) throw new StoreError('FORBIDDEN', 403)
  return summary(row)
}

async function projectMembers(tx: Transaction, actor: Actor, id: string, role: ProjectSummary['role']): Promise<ProjectMembers> {
  const values = [actor.workspaceId, id]
  const members = await tx.rows<{ userId: string; role: ProjectSummary['role'] }>(`
    SELECT m.user_id AS "userId", m.role FROM project_memberships m
    JOIN workspace_memberships w ON (w.workspace_id, w.user_id) = (m.workspace_id, m.user_id) AND w.active
    WHERE m.workspace_id = $1 AND m.project_id = $2 AND m.active
    ORDER BY m.role DESC, m.user_id
  `, values)
  const candidates = role === 'owner' ? await tx.rows<{ userId: string }>(`
    SELECT w.user_id AS "userId" FROM workspace_memberships w
    WHERE w.workspace_id = $1 AND w.active AND NOT EXISTS (
      SELECT 1 FROM project_memberships m
      WHERE (m.workspace_id, m.user_id) = (w.workspace_id, w.user_id) AND m.project_id = $2 AND m.active
    )
    ORDER BY w.user_id
  `, values) : []
  return { members: members.map((member) => ({ ...member, isCurrentUser: member.userId === actor.userId })), candidates }
}

export class ProjectQueries implements ProjectRepository {
  constructor(private readonly database: Database) {}

  list(actor: Actor): Promise<ProjectSummary[]> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      const rows = await tx.rows<ProjectRow>(visibleProjects + ' ORDER BY (p.created_at IS NULL), p.created_at DESC, p.name, p.project_id', [
        actor.workspaceId, actor.userId,
      ])
      return rows.map(summary)
    })
  }

  detail(actor: Actor, id: string): Promise<ProjectDetail> {
    return this.database.transaction(async (tx) => {
      const project = await projectSummary(tx, actor, id)
      const [discussion] = await tx.rows<NonNullable<ProjectDetail['latestDiscussion']>>(`
        SELECT c.conversation_id AS id, c.title, (
          SELECT body FROM messages
          WHERE conversation_id = c.conversation_id AND role = 'user'
          ORDER BY message_seq DESC LIMIT 1
        ) AS question
        FROM conversations c ${conversationJoins}
        WHERE ${visiblePredicate} AND c.project_id = $3 AND s.archived_at IS NULL
        ORDER BY c.last_activity_at DESC, c.conversation_id DESC LIMIT 1
      `, [actor.workspaceId, actor.userId, id])
      return { ...project, latestDiscussion: discussion ?? null }
    })
  }

  create(actor: Actor, key: string, input: CreateProjectInput): Promise<ProjectSummary> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      const identity = requestKey(actor, actor.workspaceId, 'create-project', key)
      const replay = await claimRequest<{ projectId: string }>(tx, identity, input)
      if (replay) return projectSummary(tx, actor, replay.projectId)
      const id = randomUUID()
      const inserted = await tx.run(`
        INSERT INTO projects (workspace_id, project_id, name, description, icon, directory_owner_id, directory_name_key)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (directory_owner_id, directory_name_key) DO NOTHING
      `, [actor.workspaceId, id, input.name, input.description, input.icon, actor.userId, directoryNameKey(input.name)])
      if (!inserted) throw new StoreError('PROJECT_NAME_TAKEN', 409)
      await tx.rows(`
        INSERT INTO project_memberships (workspace_id, project_id, user_id, role) VALUES ($1, $2, $3, 'owner')
      `, [actor.workspaceId, id, actor.userId])
      await recordRequest(tx, identity, { projectId: id })
      return projectSummary(tx, actor, id)
    })
  }

  remove(actor: Actor, id: string): Promise<void> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      const scope = [actor.workspaceId, id]
      const [project] = await tx.rows<{ removed_at: Date | null }>(`
        SELECT p.removed_at FROM projects p
        JOIN project_memberships m ON (m.workspace_id, m.project_id) = (p.workspace_id, p.project_id)
        WHERE p.workspace_id = $1 AND p.project_id = $2 AND p.personal_owner_id IS NULL
          AND m.user_id = $3 AND m.role = 'owner'
          AND (m.active OR p.removed_at IS NOT NULL)
        FOR NO KEY UPDATE OF p
      `, [...scope, actor.userId])
      if (!project) throw new StoreError('FORBIDDEN', 403)
      if (project.removed_at) return
      const owners = await tx.rows<{ user_id: string }>(`
        SELECT m.user_id FROM project_memberships m
        JOIN workspace_memberships w ON (w.workspace_id, w.user_id) = (m.workspace_id, m.user_id) AND w.active
        JOIN users u ON u.user_id = m.user_id AND u.active
        WHERE m.workspace_id = $1 AND m.project_id = $2 AND m.active AND EXISTS (
          SELECT 1 FROM conversations c
          WHERE (c.workspace_id, c.project_id, c.owner_id) = (m.workspace_id, m.project_id, m.user_id)
        )
        ORDER BY m.user_id
      `, scope)
      // Keep the original directory binding for chat history moved to the personal list.
      for (const { user_id: userId } of owners) {
        const personalProjectId = await ensurePersonalProject(tx, { workspaceId: actor.workspaceId, userId })
        await tx.run(`
          UPDATE conversations SET removed_project_id = $2, project_id = $4
          WHERE workspace_id = $1 AND project_id = $2 AND owner_id = $3
        `, [...scope, userId, personalProjectId])
      }
      await tx.rows('UPDATE project_memberships SET active = false WHERE workspace_id = $1 AND project_id = $2 AND active', scope)
      await tx.rows(`
        UPDATE projects SET removed_at = clock_timestamp(), directory_name_key = NULL WHERE workspace_id = $1 AND project_id = $2
      `, scope)
    })
  }

  pin(actor: Actor, id: string, pinned: boolean): Promise<ProjectSummary> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, id)
      const values = [actor.workspaceId, id, actor.userId]
      if (pinned) {
        await tx.rows('INSERT INTO project_pins (workspace_id, project_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', values)
      } else {
        await tx.rows('DELETE FROM project_pins WHERE (workspace_id, project_id, user_id) = ($1, $2, $3)', values)
      }
      return projectSummary(tx, actor, id)
    })
  }

  members(actor: Actor, id: string): Promise<ProjectMembers> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, id)
      const { role } = await projectSummary(tx, actor, id)
      return projectMembers(tx, actor, id, role)
    })
  }

  addMember(actor: Actor, id: string, userId: string): Promise<ProjectMembers> {
    return this.database.transaction(async (tx) => {
      await lockActiveProject(tx, actor.workspaceId, id)
      await checkAccess(tx, actor, id)
      const { role } = await projectSummary(tx, actor, id)
      if (role !== 'owner') throw new StoreError('FORBIDDEN', 403)
      if (userId === actor.userId) return projectMembers(tx, actor, id, role)
      const target = await tx.rows(`
        SELECT 1 FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2 AND active FOR SHARE
      `, [actor.workspaceId, userId])
      if (!target.length) throw new StoreError('NOT_FOUND', 404)
      await tx.rows(`
        INSERT INTO project_memberships (workspace_id, project_id, user_id) VALUES ($1, $2, $3)
        ON CONFLICT (workspace_id, project_id, user_id) DO UPDATE SET active = true
      `, [actor.workspaceId, id, userId])
      return projectMembers(tx, actor, id, role)
    })
  }

  sources(actor: Actor, id: string): Promise<LibrarySource[]> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, id)
      return tx.rows<LibrarySource>(`
        SELECT source_name AS name, source_version AS version FROM project_library_files
        WHERE workspace_id = $1 AND project_id = $2
      `, [actor.workspaceId, id])
    })
  }

  linkSource(actor: Actor, id: string, source: LibrarySource): Promise<void> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, id)
      await tx.rows(`
        INSERT INTO project_library_files (workspace_id, project_id, source_name, source_version)
        VALUES ($1, $2, $3, $4) ON CONFLICT (workspace_id, project_id, source_name) DO UPDATE
        SET source_version = EXCLUDED.source_version
      `, [actor.workspaceId, id, source.name, source.version])
    })
  }

  catalogItemIds(actor: Actor, id: string, itemId?: string): Promise<string[]> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, id)
      const items = await tx.rows<{ item_id: string }>(`
        SELECT item_id FROM project_catalog_items
        WHERE workspace_id = $1 AND project_id = $2 AND ($3::uuid IS NULL OR item_id = $3)
        ORDER BY item_id
      `, [actor.workspaceId, id, itemId ?? null])
      return items.map(({ item_id }) => item_id)
    })
  }

  linkCatalogItem(actor: Actor, id: string, itemId: string): Promise<void> {
    return this.database.transaction(async (tx) => {
      await checkAccess(tx, actor, id)
      await tx.rows(`
        INSERT INTO project_catalog_items (workspace_id, project_id, item_id)
        VALUES ($1, $2, $3) ON CONFLICT DO NOTHING
      `, [actor.workspaceId, id, itemId])
    })
  }
}
