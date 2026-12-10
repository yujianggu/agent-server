import { isBuiltin } from 'node:module'
import { expect, onTestFinished, test } from 'vitest'
import { schemaStatementsV64 as schemaStatements, schemaVersion } from '../schema/index.mjs'
import { auditDatabase } from '../src/adapters/persistence/audit-transaction.js'
import { BusinessDashboardQueries } from '../src/adapters/persistence/business-dashboards.js'
import type { Database, Engine, Transaction } from '../src/adapters/persistence/database.js'
import { requestPayloadHash } from '../src/adapters/persistence/idempotency.js'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { openMysqlConnection } from '../src/adapters/persistence/mysql-connection.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'
import { getGitOperation, insertGitOperation, lockInstallWorkspace, pendingGitOperations } from '../src/adapters/persistence/skill-install-git-operations.js'
import { TaskQueries } from '../src/adapters/persistence/tasks.js'

const mysqlUrl = process.env.TEST_DASHBOARD_MYSQL_URL
const engines: Engine[] = ['postgres', ...(isBuiltin('node:sqlite') ? ['sqlite'] as const : []), ...(mysqlUrl ? ['mysql'] as const : [])]
const folder = { id: '9007199254740993', uuid: 'F1000000-1111-4111-8111-111111111111', name: '目录' }
const report = { id: '9007199254740995', uuid: 'A2000000-1111-4111-8111-111111111111', name: '报表', embedUrl: 'https://bi.example/view' }
const oldFolderId = 'F3000000-1111-4111-8111-111111111111'
const deletedReportId = 'A3000000-1111-4111-8111-111111111111'
const started = new Date('2026-12-01T02:00:00.123Z')
const touched = new Date('2026-12-02T03:00:00.321Z')
const oldInput = { name: report.name, embedUrl: report.embedUrl, folderId: oldFolderId }
const oldReceipt = { id: report.uuid, ...oldInput }
const owner = { workspaceId: 'workspace', userId: 'owner' }
const legacyTaskId = 'D1000000-1111-4111-8111-111111111111'
const taskId = '9007199254740995'
const messageId = 'e1000000-1111-4111-8111-111111111111'
const turnId = 'e2000000-1111-4111-8111-111111111111'
const taskInput = { name: 'Task', prompt: 'Prompt', frequency: 'once', startAt: started.toISOString(), timeZone: 'UTC' } as const
const task = { ...taskInput, id: taskId, conversationId: '1', status: 'completed', nextRunAt: null }
const run = { turnId, trigger: 'manual', startedAt: started.toISOString(), status: 'queued' }

async function legacyDatabase(engine: Engine) {
  const db = engine === 'postgres' ? await openPgliteConnection()
    : engine === 'sqlite' ? await openSqliteConnection(':memory:') : await openMysqlConnection(mysqlUrl!)
  onTestFinished(() => db.close())
  if (engine === 'mysql') {
    const tables = (tx: Transaction) => tx.rows<{ table_name: string }>(`SELECT table_name AS table_name
      FROM information_schema.tables WHERE table_schema = DATABASE()`)
    if ((await db.transaction(tables)).length) throw new Error('TEST_DASHBOARD_MYSQL_URL must point to an empty disposable database')
    onTestFinished(() => db.transaction(async tx => {
      const remaining = await tables(tx)
      if (!remaining.length) return
      await tx.exec('SET SESSION foreign_key_checks = 0')
      try {
        await tx.exec(`DROP TABLE ${remaining.map(({ table_name }) => `\`${table_name.replaceAll('`', '``')}\``).join(', ')}`)
      } finally {
        await tx.exec('SET SESSION foreign_key_checks = 1')
      }
    }))
  }
  await db.transaction(async tx => {
    const statements = schemaStatements(engine)
    if (engine === 'mysql') for (const statement of statements) await tx.exec(statement)
    else await tx.exec(statements.join('\n'))
    await tx.exec(`INSERT INTO workspaces (workspace_id) VALUES ('workspace'), ('second')`)
    await tx.exec(`INSERT INTO users (user_id, username, display_name) VALUES ('owner', 'owner', 'Owner')`)
    await tx.exec(`INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('workspace', 'owner'), ('second', 'owner')`)
    await seedDashboards(tx)
    await seedTask(tx)
    await seedGitOperation(tx)
  })
  return db
}

async function seedDashboards(tx: Transaction) {
  await tx.run(`INSERT INTO business_dashboard_folders
    (id, folder_id, workspace_id, name, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES (CAST($1 AS BIGINT), $2, 'workspace', $3, $4, $5, 'owner', 'system'),
      (10, $2, 'second', $3, $4, $5, 'owner', 'system')`,
  [folder.id, folder.uuid, folder.name, started, touched])
  await tx.run(`INSERT INTO business_dashboard_reports
    (id, report_id, workspace_id, folder_id, name, embed_url, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES (CAST($1 AS BIGINT), $2, 'workspace', $3, $4, $5, $6, $7, 'owner', 'system'),
      (20, $2, 'second', $3, $4, $5, $6, $7, 'owner', 'system')`,
  [report.id, report.uuid, folder.uuid, report.name, report.embedUrl, started, touched])
  await tx.run(`INSERT INTO business_dashboard_pins
    (id, workspace_id, user_id, report_id, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES (30, 'workspace', 'owner', $1, $2, $3, 'owner', 'system')`, [report.uuid, started, touched])
  for (const [scope, operation, key, input, result] of [
    ['business-dashboards', 'create-folder', 'create-folder', { name: folder.name }, { id: folder.uuid, name: folder.name }],
    ['business-dashboards', 'create-report', 'moved-report', oldInput, oldReceipt],
    ['business-dashboards', 'create-report', 'deleted-report', oldInput, { ...oldReceipt, id: deletedReportId }],
    ['unrelated', 'create-report', 'other-scope', oldInput, oldReceipt],
  ] as const) {
    await tx.run(`INSERT INTO idempotency_requests (workspace_id, user_id, scope_id, operation, "key", payload_hash, result)
      VALUES ('workspace', 'owner', $1, $2, $3, $4, $5)`, [scope, operation, key, requestPayloadHash(input), JSON.stringify(result)])
  }
  if (tx.engine === 'postgres') await tx.rows(`SELECT setval(pg_get_serial_sequence('business_dashboard_folders', 'id'), CAST($1 AS BIGINT))`, ['9007199254741000'])
  if (tx.engine === 'mysql') await tx.exec('ALTER TABLE business_dashboard_folders AUTO_INCREMENT = 9007199254741001')
}

async function seedTask(tx: Transaction) {
  await tx.exec(`INSERT INTO projects (id, workspace_id, owner_user_id, name) VALUES (1, 'workspace', 'owner', 'Project')`)
  await tx.exec(`INSERT INTO conversations (id, workspace_id, owner_id, project_id, title, provider_id)
    VALUES (1, 'workspace', 'owner', 1, 'Task', 'codex')`)
  if (tx.engine === 'postgres') {
    await tx.exec(`SELECT setval(pg_get_serial_sequence('projects', 'id'), 1);
      SELECT setval(pg_get_serial_sequence('conversations', 'id'), 1)`)
  }
  await tx.run(`INSERT INTO messages (message_id, workspace_id, conversation_id, message_seq, role, body)
    VALUES ($1, 'workspace', 1, 1, 'user', 'Prompt')`, [messageId])
  await tx.run(`INSERT INTO turns (turn_id, workspace_id, conversation_id, user_message_id, status)
    VALUES ($1, 'workspace', 1, $2, 'completed')`, [turnId, messageId])
  await tx.run(`INSERT INTO scheduled_tasks (id, task_id, workspace_id, owner_id, conversation_id, name, prompt,
    frequency, start_at, time_zone, status) VALUES (CAST($1 AS BIGINT), $2, 'workspace', 'owner', 1, 'Task',
    'Prompt', 'once', $3, 'UTC', 'completed')`, [taskId, legacyTaskId, started])
  await tx.run(`INSERT INTO scheduled_task_runs (id, task_id, workspace_id, conversation_id, turn_id, "trigger", started_at)
    VALUES (50, $1, 'workspace', 1, $2, 'manual', $3)`, [legacyTaskId, turnId, started])
  await tx.run(`INSERT INTO idempotency_requests (id, workspace_id, user_id, scope_id, operation, "key", payload_hash, result)
    VALUES (CAST($1 AS BIGINT), 'workspace', 'owner', 'workspace', 'create-task', 'create-task', $2, $3),
      (CAST($4 AS BIGINT), 'workspace', 'owner', $5, 'run-task', 'run-task', $6, $7)`,
  ['9007199254740995', requestPayloadHash(taskInput), JSON.stringify({ ...task, id: legacyTaskId }),
    '9007199254740996', legacyTaskId, requestPayloadHash({}), JSON.stringify(run)])
}

async function seedGitOperation(tx: Transaction) {
  await tx.run(`INSERT INTO skill_install_git_operations
    (id, operation_id, workspace_id, owner_user_id, scope_type, scope_id, skill_key, kind, source,
     source_commit, target_path, payload, status, attempt_count, next_attempt_at,
     created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES (41, 'B1000000-1111-4111-8111-111111111111', 'workspace', 'owner', 'user', 'owner',
      'demo', 'install', 'mine', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'workspaces/workspace/users/owner/demo', '{}', 'pending', 2, $1, $2, $2, 'owner', 'owner')`, [started, started])
}

function simulateMysqlCrash(db: Database, table: string): Database {
  return { ...db, transaction: use => db.transaction(tx => use({
    ...tx,
    async exec(sql) {
      await tx.exec(sql)
      if (sql.startsWith('RENAME TABLE') && sql.includes(`"${table}" TO`)) throw new Error(`Interrupted after swapping ${table}`)
    },
  })) }
}

test.each(engines)('migrates %s v64 dashboards, scheduled tasks and Git operations with existing data', async engine => {
  const db = await legacyDatabase(engine)
  if (engine === 'mysql') {
    for (const table of ['business_dashboard_folders', 'scheduled_tasks', 'skill_install_git_operations']) {
      await expect(initialize(simulateMysqlCrash(db, table), engine)).rejects.toThrow(`Interrupted after swapping ${table}`)
      expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 64 }])
    }
  }
  const migrationDb: Database = engine === 'postgres' ? { ...db, transaction: use => db.transaction(async tx => {
    await tx.exec(`SET LOCAL TIME ZONE 'Asia/Shanghai'`)
    return use(tx)
  }) } : db
  await initialize(migrationDb, engine)
  await initialize(db, engine)
  if (engine === 'mysql') {
    const indexes = await db.transaction(tx => tx.rows<{ index_name: string }>(`SELECT DISTINCT index_name AS index_name
      FROM information_schema.statistics WHERE table_schema = DATABASE()
        AND table_name IN ('scheduled_tasks', 'scheduled_task_runs', 'skill_install_git_operations')`))
    expect(indexes.map(row => row.index_name)).toEqual(expect.arrayContaining([
      'scheduled_tasks_due', 'scheduled_tasks_owner', 'scheduled_task_runs_recent',
      'skill_install_git_location', 'skill_install_git_due',
    ]))
  }
  await db.transaction(async tx => {
    expect(await tx.rows('SELECT version FROM schema_migrations')).toEqual([{ version: schemaVersion }])
    for (const table of ['business_dashboard_folders', 'business_dashboard_reports', 'business_dashboard_pins']) {
      expect(await tx.rows(`SELECT created_at, updated_at, created_by_user_id, updated_by_user_id FROM ${table}
        WHERE workspace_id = 'workspace'`)).toEqual([{ created_at: started, updated_at: touched, created_by_user_id: 'owner', updated_by_user_id: 'system' }])
    }
    expect(await tx.rows(`SELECT id, folder_id FROM business_dashboard_reports WHERE workspace_id = 'workspace'`))
      .toEqual([{ id: report.id, folder_id: folder.id }])
    expect(await tx.rows('SELECT id, report_id FROM business_dashboard_pins')).toEqual([{ id: 30, report_id: report.id }])
    expect(await tx.rows('SELECT id, workspace_id, status, attempt_count, next_attempt_at FROM skill_install_git_operations'))
      .toEqual([{ id: 41, workspace_id: 'workspace', status: 'pending', attempt_count: 2, next_attempt_at: started }])
    expect(await pendingGitOperations(tx, 10)).toEqual(['41'])
    expect(await getGitOperation(tx, '41')).toMatchObject({ id: '41', status: 'pending', targetPath: 'workspaces/workspace/users/owner/demo' })
    expect(await tx.rows(`SELECT workspace_id, resource_type, legacy_id, folder_id, report_id
      FROM business_dashboard_legacy_ids ORDER BY workspace_id, resource_type`)).toEqual([
      { workspace_id: 'second', resource_type: 'folder', legacy_id: folder.uuid.toLowerCase(), folder_id: 10, report_id: null },
      { workspace_id: 'second', resource_type: 'report', legacy_id: report.uuid.toLowerCase(), folder_id: null, report_id: 20 },
      { workspace_id: 'workspace', resource_type: 'folder', legacy_id: folder.uuid.toLowerCase(), folder_id: folder.id, report_id: null },
      { workspace_id: 'workspace', resource_type: 'report', legacy_id: report.uuid.toLowerCase(), folder_id: null, report_id: report.id },
    ])
    expect(await tx.rows(`SELECT "key", payload_hash, result FROM idempotency_requests
      WHERE operation IN ('create-folder', 'create-report') ORDER BY "key"`)).toEqual([
      { key: 'create-folder', payload_hash: requestPayloadHash({ name: folder.name }), result: { id: folder.id, name: folder.name } },
      { key: 'deleted-report', payload_hash: requestPayloadHash(oldInput), result: { ...oldReceipt, id: deletedReportId } },
      { key: 'moved-report', payload_hash: requestPayloadHash(oldInput), result: { ...oldReceipt, id: report.id, folderId: folder.id } },
      { key: 'other-scope', payload_hash: requestPayloadHash(oldInput), result: oldReceipt },
    ])
  })
  const schedules = new TaskQueries(auditDatabase(db))
  const dashboards = new BusinessDashboardQueries(auditDatabase(db))
  const nextFolderId = engine === 'sqlite' ? '9007199254740994' : '9007199254741001'
  expect(await dashboards.saveFolder(owner, { name: '新目录' }, { key: 'new-folder' })).toEqual({ id: nextFolderId, name: '新目录' })
  expect(await dashboards.resolveReportId(owner, report.uuid)).toBe(report.id)
  expect(await schedules.create(owner, 'create-task', taskInput)).toEqual(task)
  expect(await schedules.run(owner, legacyTaskId, 'run-task')).toEqual(run)
  expect(await schedules.run(owner, taskId, 'run-task')).toEqual(run)
  expect(await schedules.detail(owner, legacyTaskId)).toEqual({ task, runs: [{ ...run, status: 'completed' }] })
  await expect(schedules.detail({ ...owner, workspaceId: 'second' }, legacyTaskId)).rejects.toMatchObject({ status: 404 })
  const startAt = '2040-12-01T02:00:00.000Z'
  expect(await schedules.update(owner, legacyTaskId, { ...taskInput, startAt })).toMatchObject({ id: taskId, nextRunAt: startAt })
  expect(await schedules.create(owner, 'fresh-task', { ...taskInput, startAt })).toMatchObject({ id: '9007199254740996', nextRunAt: startAt })
  await auditDatabase(db).transaction(async tx => {
    await lockInstallWorkspace(tx, owner.workspaceId)
    const existing = await getGitOperation(tx, '41')
    expect(await insertGitOperation(tx, { ...existing!, skillKey: 'second-demo' })).toBe('42')
  })
  await expect(db.transaction(tx => tx.run(`UPDATE business_dashboard_pins SET report_id = 20 WHERE id = 30`)))
    .rejects.toMatchObject({ code: '23503' })
  await expect(db.transaction(tx => tx.run('UPDATE scheduled_task_runs SET task_id = 1 WHERE id = 50')))
    .rejects.toMatchObject({ code: '23503' })
  await db.transaction(async tx => {
    await tx.run(`DELETE FROM business_dashboard_reports WHERE workspace_id = 'workspace' AND id = CAST($1 AS BIGINT)`, [report.id])
    expect(await tx.rows(`SELECT id FROM business_dashboard_pins`)).toEqual([])
    expect(await tx.rows(`SELECT report_id FROM business_dashboard_legacy_ids WHERE resource_type = 'report'`)).toEqual([{ report_id: 20 }])
  })
})
