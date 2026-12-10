import { isBuiltin } from 'node:module'
import { expect, onTestFinished, test } from 'vitest'
import { schemaStatementsV60, schemaStatementsV61, schemaVersion } from '../schema/index.mjs'
import type { Transaction } from '../src/adapters/persistence/database.js'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { ProjectQueries } from '../src/adapters/persistence/projects.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'

const engines = ['postgres', ...(isBuiltin('node:sqlite') ? ['sqlite'] as const : [])] as const
const owner = { workspaceId: 'workspace', userId: 'owner' }
const member = { workspaceId: 'workspace', userId: 'member' }
const projectId = '9007199254740993'
const conversationKey = '9007199254740994'
const conversationId = '406a4e02-8ae1-4107-9074-64852765dc69'
const messageId = '517a4e02-8ae1-4107-9074-64852765dc69'
const replyId = '628a4e02-8ae1-4107-9074-64852765dc69'
const turnId = '739a4e02-8ae1-4107-9074-64852765dc69'
const taskId = '840a4e02-8ae1-4107-9074-64852765dc69'
const recordedAt = new Date('2026-12-01T02:00:00.123Z')

async function legacyDatabase(engine: (typeof engines)[number], version: 60 | 61 = 60) {
  const db = engine === 'postgres' ? await openPgliteConnection() : await openSqliteConnection(':memory:')
  onTestFinished(() => db.close())
  await db.transaction(async tx => {
    await tx.exec((version === 60 ? schemaStatementsV60(engine) : schemaStatementsV61(engine)).join('\n'))
    await tx.exec(`
      INSERT INTO workspaces (workspace_id) VALUES ('workspace');
      INSERT INTO users (user_id, username, display_name) VALUES ('owner', 'owner', 'Owner'), ('member', 'member', 'Member');
      INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('workspace', 'owner'), ('workspace', 'member');
    `)
  })
  return db
}

async function seedProjectSkill(tx: Transaction) {
  const commit = 'a'.repeat(40)
  const when = new Date('2026-12-01T02:00:00.000Z')
  await tx.run(`INSERT INTO managed_skill_spaces
    (workspace_id, user_id, user_path, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ($1, $2, 'owner', $3, $3, $2, $2)`, [owner.workspaceId, owner.userId, when])
  await tx.run(`INSERT INTO managed_skills
    (workspace_id, skill_id, owner_user_id, name, summary, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ($1, 'fixture-skill', $2, 'Fixture skill', '', $3, $3, $2, $2)`, [owner.workspaceId, owner.userId, when])
  await tx.run(`INSERT INTO managed_skill_installable_versions
    (skill_id, version_number, draft_commit, name, summary, scenario, trial_result, confirmed_by, confirmed_at,
      created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ('fixture-skill', 1, $1, 'Fixture skill', '', '', '', $2, $3, $3, $3, $2, $2)`, [commit, owner.userId, when])
  await tx.run(`INSERT INTO managed_skill_installations
    (workspace_id, scope_type, project_id, skill_id, version_number, source, source_commit,
      installed_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ($1, 'project', CAST($2 AS BIGINT), 'fixture-skill', 1, 'mine', $3, $4, $4, $4, $5, $5)`,
    [owner.workspaceId, projectId, commit, when, owner.userId])
}

test.each(engines)('migrates %s v60 projects to private ownership and preserves project data', async engine => {
  const db = await legacyDatabase(engine)
  await db.transaction(async tx => {
    await tx.run(`INSERT INTO projects (id, workspace_id, name) VALUES (CAST($1 AS BIGINT), $2, $3)`,
      [projectId, owner.workspaceId, 'Private project'])
    for (const [actor, role] of [[owner, 'owner'], [member, 'member']] as const) {
      await tx.run(`INSERT INTO project_memberships (workspace_id, project_id, user_id, role)
        VALUES ($1, CAST($2 AS BIGINT), $3, $4)`, [actor.workspaceId, projectId, actor.userId, role])
      await tx.run(`INSERT INTO project_pins (workspace_id, project_id, user_id, created_at, created_by_user_id)
        VALUES ($1, CAST($2 AS BIGINT), $3, $4, $3)`, [actor.workspaceId, projectId, actor.userId, recordedAt])
    }
    await tx.run(`INSERT INTO conversations (id, conversation_id, workspace_id, owner_id, project_id, title, provider_id, created_at)
      VALUES (CAST($1 AS BIGINT), $2, $3, $4, CAST($5 AS BIGINT), 'Private chat', 'codex', $6)`,
      [conversationKey, conversationId, owner.workspaceId, owner.userId, projectId, recordedAt])
    await tx.run(`INSERT INTO messages (message_id, conversation_id, workspace_id, message_seq, role, body)
      VALUES ($1, $2, $3, 1, 'user', 'Keep this message')`, [messageId, conversationId, owner.workspaceId])
    await tx.run(`INSERT INTO provider_threads (workspace_id, conversation_id, provider_id, runtime_scope_id, provider_thread_id)
      VALUES ($1, $2, 'codex', 'fixture', 'preserved-upstream-id')`, [owner.workspaceId, conversationId])
    for (const [operation, scope] of [['create', owner.workspaceId], ['continue', conversationId]]) {
      await tx.run(`INSERT INTO idempotency_requests (workspace_id, user_id, scope_id, operation, "key", payload_hash, result)
        VALUES ($1, $2, $3, $4, 'fixture-key', 'fixture-hash', $5)`, [owner.workspaceId, owner.userId, scope, operation,
        JSON.stringify({ conversationId, messageId })])
    }
    await seedProjectSkill(tx)
    await tx.run(`INSERT INTO projects (id, workspace_id, name, removed_at) VALUES (2, $1, 'Removed project', $2)`,
      [owner.workspaceId, recordedAt])
    await tx.run(`INSERT INTO project_memberships (workspace_id, project_id, user_id, role, active)
      VALUES ($1, 2, $2, 'owner', FALSE)`, [owner.workspaceId, owner.userId])
    await tx.run(`INSERT INTO projects (id, workspace_id, name, personal_owner_id) VALUES (3, $1, 'Personal project', $2)`,
      [member.workspaceId, member.userId])
    await tx.run(`INSERT INTO project_memberships (workspace_id, project_id, user_id, role)
      VALUES ($1, 3, $2, 'owner')`, [member.workspaceId, member.userId])
  })

  await initialize(db, engine)
  await initialize(db, engine)
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: schemaVersion }])
  await expect(db.transaction(tx => tx.rows('SELECT id FROM project_memberships'))).rejects.toThrow(/project_memberships/)
  expect(await db.transaction(tx => tx.rows('SELECT id, owner_user_id, personal_owner_id FROM projects ORDER BY id'))).toEqual([
    { id: 2, owner_user_id: owner.userId, personal_owner_id: null },
    { id: 3, owner_user_id: member.userId, personal_owner_id: member.userId },
    { id: projectId, owner_user_id: owner.userId, personal_owner_id: null },
  ])
  expect(await db.transaction(tx => tx.rows('SELECT id, user_id, created_at, created_by_user_id FROM project_pins')))
    .toEqual([{ id: 1, user_id: owner.userId, created_at: recordedAt, created_by_user_id: owner.userId }])
  expect(await db.transaction(tx => tx.rows('SELECT removed_at FROM projects WHERE id = 2')))
    .toEqual([{ removed_at: recordedAt }])
  expect(await db.transaction(tx => tx.rows('SELECT id, project_id, created_at FROM conversations'))).toEqual([
    { id: conversationKey, project_id: projectId, created_at: recordedAt },
  ])
  expect(await db.transaction(tx => tx.rows('SELECT legacy_conversation_id, conversation_id FROM conversation_legacy_ids'))).toEqual([
    { legacy_conversation_id: conversationId, conversation_id: conversationKey },
  ])
  expect(await db.transaction(tx => tx.rows('SELECT conversation_id, body FROM messages'))).toEqual([
    { conversation_id: conversationKey, body: 'Keep this message' },
  ])
  expect(await db.transaction(tx => tx.rows('SELECT conversation_id, provider_thread_id FROM provider_threads'))).toEqual([
    { conversation_id: conversationKey, provider_thread_id: 'preserved-upstream-id' },
  ])
  expect(await db.transaction(tx => tx.rows('SELECT operation, scope_id, result FROM idempotency_requests ORDER BY operation'))).toEqual([
    { operation: 'continue', scope_id: conversationKey, result: { conversationId: conversationKey, messageId } },
    { operation: 'create', scope_id: owner.workspaceId, result: { conversationId: conversationKey, messageId } },
  ])
  expect(await db.transaction(tx => tx.rows(`SELECT project_id, skill_id FROM managed_skill_installations WHERE scope_type = 'project'`)))
    .toEqual([{ project_id: projectId, skill_id: 'fixture-skill' }])

  const projects = new ProjectQueries(db)
  expect(await projects.list(owner)).toMatchObject([{ id: projectId, name: 'Private project', pinned: true }])
  expect(await projects.list(member)).toEqual([])
  await expect(projects.detail(member, projectId)).rejects.toMatchObject({ status: 403 })
})

test.each(engines)('migrates %s v61 turn history and scheduled task runs for the same conversation', async engine => {
  const db = await legacyDatabase(engine, 61)
  await db.transaction(async tx => {
    await tx.exec(`INSERT INTO projects (id, workspace_id, owner_user_id, name) VALUES (1, 'workspace', 'owner', 'Project')`)
    await tx.run(`INSERT INTO conversations (id, conversation_id, workspace_id, owner_id, project_id, title, provider_id)
      VALUES (CAST($1 AS BIGINT), $2, 'workspace', 'owner', 1, 'History', 'codex')`, [conversationKey, conversationId])
    await tx.run(`INSERT INTO messages (message_id, workspace_id, conversation_id, message_seq, role, body)
      VALUES ($1, 'workspace', $2, 1, 'user', 'Question')`, [messageId, conversationId])
    await tx.run(`INSERT INTO turns (turn_id, workspace_id, conversation_id, user_message_id, status)
      VALUES ($1, 'workspace', $2, $3, 'completed')`, [turnId, conversationId, messageId])
    await tx.run(`INSERT INTO messages (message_id, workspace_id, conversation_id, message_seq, role, body, reply_to_turn_id)
      VALUES ($1, 'workspace', $2, 2, 'assistant', 'Answer', $3)`, [replyId, conversationId, turnId])
    await tx.run(`INSERT INTO scheduled_tasks (task_id, workspace_id, owner_id, conversation_id, name, prompt, frequency, start_at, time_zone, status)
      VALUES ($1, 'workspace', 'owner', $2, 'Task', 'Prompt', 'once', $3, 'UTC', 'completed')`, [taskId, conversationId, recordedAt])
    await tx.run(`INSERT INTO scheduled_task_runs (task_id, workspace_id, conversation_id, turn_id, "trigger", started_at)
      VALUES ($1, 'workspace', $2, $3, 'manual', $4)`, [taskId, conversationId, turnId, recordedAt])
  })

  await initialize(db, engine)
  expect(await db.transaction(tx => tx.rows(`SELECT t.conversation_id, t.user_message_id, t.input_role, m.reply_to_turn_id,
      r.task_id, a.legacy_task_id, r.started_at
    FROM turns t JOIN messages m ON m.reply_to_turn_id = t.turn_id JOIN scheduled_task_runs r ON r.turn_id = t.turn_id
    JOIN scheduled_task_legacy_ids a ON (a.workspace_id, a.task_id) = (r.workspace_id, r.task_id)`))).toEqual([{
    conversation_id: conversationKey, user_message_id: messageId, input_role: 'user',
    reply_to_turn_id: turnId, task_id: 1, legacy_task_id: taskId, started_at: recordedAt,
  }])
  const [next] = await db.transaction(tx => tx.rows<{ id: string | number }>(`INSERT INTO conversations
    (workspace_id, owner_id, project_id, title, provider_id) VALUES ('workspace', 'owner', 1, 'New chat', 'codex') RETURNING id`))
  expect(next?.id).toBe('9007199254740995')
})

for (const engine of engines) {
  test.each(['missing owner', 'inactive owner', 'different personal owner'] as const)(
    `rejects a v60 project with %s before changing ${engine} data`, async state => {
      const db = await legacyDatabase(engine)
      const personalOwner = state === 'different personal owner' ? member.userId : null
      await db.transaction(async tx => {
        await tx.run(`INSERT INTO projects (id, workspace_id, name, personal_owner_id, directory_owner_id)
          VALUES (1, $1, 'Invalid project', $2, $3)`, [owner.workspaceId, personalOwner, owner.userId])
        if (state !== 'missing owner') {
          await tx.run(`INSERT INTO project_memberships (workspace_id, project_id, user_id, role, active)
            VALUES ($1, 1, $2, 'owner', $3)`, [owner.workspaceId, owner.userId, state !== 'inactive owner'])
        }
      })
      await expect(initialize(db, engine)).rejects.toThrow('Cannot migrate private projects')
      expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 60 }])
      expect(await db.transaction(tx => tx.rows('SELECT id, personal_owner_id FROM projects'))).toEqual([
        { id: 1, personal_owner_id: personalOwner },
      ])
      expect(await db.transaction(tx => tx.rows('SELECT user_id FROM project_memberships')))
        .toEqual(state === 'missing owner' ? [] : [{ user_id: owner.userId }])
    },
  )
}
