import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { auditDatabase } from '../src/adapters/persistence/audit-transaction.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { withAuditUser } from '../src/audit-actor.js'
import { openDatabase, type Transaction } from '../src/adapters/persistence/database.js'
import { initialize, initializeLegacySchemaToV59 } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'
import { businessDashboardSchemaStatements, homeWorkItemSchemaStatements, managedPluginSchemaStatements, managedSkillSchemaStatements, projectSkillSchemaStatements, renderDatabaseSchema, schemaStatementsV41, schemaStatementsV49, schemaTablesV41, schemaVersion } from '../schema/index.mjs'

async function readAudit(tx: Transaction, table: 'users' | 'turns', businessId: string) {
  const [row] = await tx.rows(`SELECT id, created_at, created_by_user_id, updated_at, updated_by_user_id
    FROM ${table} WHERE ${table === 'users' ? 'user_id' : 'turn_id'} = $1`, [businessId])
  return row
}

const engines = [
  { name: 'PGlite', databaseUrl: undefined },
  ...(isBuiltin('node:sqlite') ? [{ name: 'SQLite', databaseUrl: 'sqlite::memory:' }] : []),
  ...(process.env.TEST_DATABASE_URL ? [{ name: 'external', databaseUrl: process.env.TEST_DATABASE_URL }] : []),
]

test.for(engines)('preserves audit metadata across no-op and real changes ($name)', async (options, t) => {
  const db = await openDatabase(options)
  t.onTestFinished(() => db.close())
  await db.transaction(async tx => {
    const query = tx.engine === 'sqlite'
      ? `SELECT name FROM main.sqlite_schema WHERE type = 'trigger'
         UNION ALL SELECT name FROM temp.sqlite_schema WHERE type = 'trigger'`
      : `SELECT trigger_name AS trigger_name FROM information_schema.triggers
         WHERE trigger_schema = ${tx.engine === 'mysql' ? 'DATABASE()' : 'current_schema()'} ORDER BY trigger_name`
    const triggers = await tx.rows(query)
    expect(triggers).toEqual(tx.engine === 'mysql' ? [
      { trigger_name: 'skill_install_scope_check_insert' }, { trigger_name: 'skill_install_scope_check_update' },
    ] : [])
    const [marker] = await tx.rows('SELECT * FROM schema_migrations')
    expect(marker).toMatchObject({
      version: schemaVersion, created_by_user_id: 'system', updated_by_user_id: 'system',
      created_at: expect.any(Date), updated_at: expect.any(Date),
    })
    expect(marker?.updated_at).toEqual(marker?.created_at)
  })
  const workspace = randomUUID()
  const owner = randomUUID()
  const message = randomUUID()
  const turn = randomUUID()
  const before = await withAuditUser(owner, () => db.transaction(async (tx) => {
    await tx.rows("INSERT INTO users (user_id, display_name, created_by_user_id) VALUES ($1, 'Member', 'forged')", [owner])
    await tx.rows('INSERT INTO workspaces (workspace_id) VALUES ($1)', [workspace])
    await tx.rows('INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ($1, $2)', [workspace, owner])
    await tx.run(`INSERT INTO projects (workspace_id, name, owner_user_id, personal_owner_id)
      VALUES ($1, '个人聊天', $2, $2)`, [workspace, owner])
    const [project] = await tx.rows('SELECT id FROM projects WHERE workspace_id = $1 AND personal_owner_id = $2',
      [workspace, owner])
    expect(project).toBeDefined()
    await tx.rows(`INSERT INTO conversations (workspace_id, owner_id, project_id, title, provider_id)
      VALUES ($1, $2, $3, 'Title', 'codex')`, [workspace, owner, project!.id])
    const [conversation] = await tx.rows('SELECT id FROM conversations WHERE workspace_id = $1 AND owner_id = $2', [workspace, owner])
    expect(conversation).toBeDefined()
    await tx.rows(`INSERT INTO messages (message_id, workspace_id, conversation_id, message_seq, role, body)
      VALUES ($1, $2, $3, 1, 'user', 'Hello')`, [message, workspace, conversation!.id])
    await tx.rows(`INSERT INTO turns (turn_id, workspace_id, conversation_id, user_message_id, status)
      VALUES ($1, $2, $3, $4, 'queued')`, [turn, workspace, conversation!.id, message])
    return readAudit(tx, 'users', owner)
  }))
  expect(before).toMatchObject({
    created_at: expect.any(Date), updated_at: expect.any(Date), created_by_user_id: owner, updated_by_user_id: owner,
  })
  await db.transaction(async (tx) => {
    const originalTurn = await readAudit(tx, 'turns', turn)
    await tx.rows("UPDATE turns SET status = 'queued' WHERE turn_id = $1", [turn])
    expect(await readAudit(tx, 'turns', turn)).toEqual(originalTurn)
    await tx.rows(`UPDATE users SET display_name = 'Member', created_by_user_id = 'forged',
      created_at = NULL, updated_by_user_id = 'forged', updated_at = NULL WHERE user_id = $1`, [owner])
    expect(await readAudit(tx, 'users', owner)).toEqual(before)
    await tx.rows("UPDATE users SET display_name = 'Renamed' WHERE user_id = $1", [owner])
    expect(await readAudit(tx, 'users', owner)).toMatchObject({
      created_at: before?.created_at, created_by_user_id: owner, updated_by_user_id: 'system', updated_at: expect.any(Date),
    })
  })
  const editor = randomUUID()
  await withAuditUser(editor, () => db.transaction(async tx => {
    const previous = await readAudit(tx, 'users', owner)
    const upsert = `INSERT INTO users (user_id, display_name) VALUES ($1, $2)
      ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name`
    await tx.run(upsert, [owner, 'Renamed'])
    expect(await readAudit(tx, 'users', owner)).toEqual(previous)
    await tx.run(upsert, [owner, 'Edited'])
    expect(await readAudit(tx, 'users', owner)).toMatchObject({
      id: before?.id, created_at: before?.created_at, created_by_user_id: owner,
      updated_by_user_id: editor, updated_at: expect.any(Date),
    })
  }))
})

test('rejects legacy databases before any changes', async (t) => {
  const db = await openPgliteConnection()
  t.onTestFinished(() => db.close())
  await db.transaction(tx => tx.exec('CREATE TABLE schema_migrations (version integer PRIMARY KEY); INSERT INTO schema_migrations VALUES (20)'))
  await expect(initialize(db, 'postgres')).rejects.toThrow(/empty database/)
  expect(await db.transaction(tx => tx.rows('SELECT * FROM schema_migrations'))).toEqual([{ version: 20 }])
  expect(await db.transaction(tx => tx.rows('SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()')))
    .toEqual([{ table_name: 'schema_migrations' }])
})

const migrationEngines = [
  { engine: 'postgres', open: openPgliteConnection },
  ...(isBuiltin('node:sqlite') ? [{ engine: 'sqlite', open: () => openSqliteConnection(':memory:') } as const] : []),
] as const

test.for(migrationEngines)('v48 drops the draft branch allocation while preserving the author space ($engine)', async ({ engine, open }, t) => {
  const db = await open()
  t.onTestFinished(() => db.close())
  await db.transaction(tx => tx.exec(schemaStatementsV49(engine).join('\n')))
  const audited = auditDatabase(db)
  const actor = { workspaceId: 'team', userId: 'author' }
  const skills = new ManagedSkillRepository(audited)
  await audited.transaction(async tx => {
    await tx.run("INSERT INTO workspaces (workspace_id) VALUES ('team')")
    await tx.run("INSERT INTO users (user_id, display_name) VALUES ('author', '作者')")
    await tx.run("INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('team', 'author')")
  })
  const item = await skills.create(actor, { id: 'weekly-notes', name: '周报', summary: '整理会议' })
  const spaces = () => db.transaction(tx => tx.rows('SELECT * FROM managed_skill_spaces'))
  const before = await spaces()
  await db.transaction(async tx => {
    await tx.exec("ALTER TABLE managed_skill_spaces ADD COLUMN draft_branch TEXT NOT NULL DEFAULT 'draft/02'")
    await tx.run('UPDATE schema_migrations SET version = 48')
  })
  await initializeLegacySchemaToV59(db, engine)
  await initializeLegacySchemaToV59(db, engine)
  expect(await spaces()).toEqual(before)
  expect(await skills.owned(actor, item.id)).toMatchObject({ draftBranch: 'draft/01', draftPath: item.draftPath })
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
})

test.for(migrationEngines)('migrates v40 personal skill installations into the shared table ($engine)', async ({ engine, open }, t) => {
  const db = await open()
  t.onTestFinished(() => db.close())
  await db.transaction(tx => tx.exec(schemaStatementsV41(engine)
    .filter(sql => !sql.includes('managed_project_skill_installations')).join('\n') + '\nUPDATE schema_migrations SET version = 40'))
  const audited = auditDatabase(db)
  const actor = { workspaceId: 'team', userId: 'author' }
  const id = 'weekly-notes'
  // Current workspace initialization also writes official sources, which v40 cannot represent.
  await audited.transaction(async tx => {
    await tx.run('INSERT INTO workspaces (workspace_id) VALUES ($1)', [actor.workspaceId])
    await tx.run('INSERT INTO users (user_id, display_name) VALUES ($1, $1)', [actor.userId])
    await tx.run('INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ($1, $2)', [actor.workspaceId, actor.userId])
    await tx.run(`INSERT INTO managed_skill_spaces (workspace_id, user_id, draft_branch, user_path)
      VALUES ($1, $2, 'draft/02', 'skills/team/author')`, [actor.workspaceId, actor.userId])
    await tx.run(`INSERT INTO managed_skills (workspace_id, skill_id, owner_user_id, name, summary)
      VALUES ($1, $2, $3, '周报', '整理会议')`, [actor.workspaceId, id, actor.userId])
  })
  const skills = new ManagedSkillRepository(audited)
  await db.transaction(tx => tx.run(`INSERT INTO managed_skill_versions (skill_id, version_number, draft_commit, name, summary,
    scenario, trial_result, confirmed_by, confirmed_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ($1, 1, $2, '周报', '整理会议', '周会', '核对通过', 'author', $3::timestamptz, $3::timestamptz, $3::timestamptz,
      'author', 'author')`, [id, 'a'.repeat(40), new Date()]))
  const installedAt = new Date('2025-04-05T06:07:08.123Z')
  await audited.transaction(tx => tx.run(`INSERT INTO managed_skill_installations
    (workspace_id, user_id, skill_id, version_number, source, source_commit, installed_at)
    VALUES ($1, $2, $3, 1, 'mine', $4, $5::timestamptz)`,
  [actor.workspaceId, actor.userId, id, 'a'.repeat(40), installedAt]))
  const [original] = await db.transaction(tx => tx.rows('SELECT * FROM managed_skill_installations'))

  await initializeLegacySchemaToV59(db, engine)
  await initializeLegacySchemaToV59(db, engine)
  expect(await db.transaction(tx => tx.rows("SELECT * FROM managed_skill_installations WHERE scope_type = 'user'")))
    .toEqual([{ ...original, scope_type: 'user', project_id: null, repository_item_id: null }])
  expect(await skills.installations(actor)).toMatchObject([
    { skill: { id }, version: 1, source: 'mine', commit: 'a'.repeat(40), installedAt: installedAt.toISOString() },
  ])
  expect((await skills.version(actor, id, 1)).firstInstalledAt).toBe(installedAt.toISOString())
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
})

test.for(migrationEngines)('adds dashboards to v38 and preserves existing home work items ($engine)', async ({ engine, open }, t) => {
  const db = await open()
  t.onTestFinished(() => db.close())
  const newStatements = new Set([...businessDashboardSchemaStatements(engine), ...projectSkillSchemaStatements(engine)])
  await db.transaction(tx => tx.exec(`
    ${schemaStatementsV41(engine).filter(sql => !newStatements.has(sql)).join('\n')}
    UPDATE schema_migrations SET version = 38;
    INSERT INTO workspaces (workspace_id) VALUES ('team');
    INSERT INTO users (user_id, display_name) VALUES ('member', '原有成员');
    INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('team', 'member');
  `))
  await db.transaction(tx => tx.run(`INSERT INTO home_work_items
    (work_item_id, workspace_id, user_id, kind, title, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ($1, 'team', 'member', 'issue', '原有事项', $2::timestamptz, $2::timestamptz, 'member', 'member')`,
  [randomUUID(), new Date()]))
  await initializeLegacySchemaToV59(db, engine)
  await initializeLegacySchemaToV59(db, engine)
  expect(await db.transaction(tx => tx.rows('SELECT title FROM home_work_items'))).toEqual([{ title: '原有事项' }])
  expect(await db.transaction(tx => tx.rows('SELECT folder_id FROM business_dashboard_folders'))).toEqual([])
  expect(await db.transaction(tx => tx.rows('SELECT report_id FROM business_dashboard_reports'))).toEqual([])
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
})

test.for(migrationEngines)('adds private dashboard pins to v39 without replacing existing reports ($engine)', async ({ engine, open }, t) => {
  const db = await open()
  t.onTestFinished(() => db.close())
  const folderId = randomUUID()
  const reportId = randomUUID()
  const now = new Date()
  await db.transaction(async tx => {
    await tx.exec(schemaStatementsV41(engine).filter(sql => !sql.includes('business_dashboard_pins') && !sql.includes('managed_project_skill_installations')).join('\n'))
    await tx.exec("UPDATE schema_migrations SET version = 39; INSERT INTO workspaces (workspace_id) VALUES ('team')")
    await tx.run(`INSERT INTO business_dashboard_folders
      (workspace_id, folder_id, name, created_at, updated_at, created_by_user_id, updated_by_user_id)
      VALUES ('team', $1, '品質', $2::timestamptz, $2::timestamptz, 'system', 'system')`, [folderId, now])
    await tx.run(`INSERT INTO business_dashboard_reports
      (workspace_id, report_id, folder_id, name, embed_url, created_at, updated_at, created_by_user_id, updated_by_user_id)
      VALUES ('team', $1, $2, '品质看板', 'https://bi.example/embed', $3::timestamptz, $3::timestamptz, 'system', 'system')`,
    [reportId, folderId, now])
  })
  await initializeLegacySchemaToV59(db, engine)
  await initializeLegacySchemaToV59(db, engine)
  expect(await db.transaction(tx => tx.rows('SELECT report_id FROM business_dashboard_reports'))).toEqual([{ report_id: reportId }])
  expect(await db.transaction(tx => tx.rows('SELECT report_id FROM business_dashboard_pins'))).toEqual([])
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
})

test.for(migrationEngines)('adds empty work item storage to v37 and preserves existing users ($engine)', async ({ engine, open }, t) => {
  const db = await open()
  t.onTestFinished(() => db.close())
  const newStatements = new Set([...homeWorkItemSchemaStatements(engine), ...businessDashboardSchemaStatements(engine), ...projectSkillSchemaStatements(engine)])
  await db.transaction(tx => tx.exec(`
    ${schemaStatementsV41(engine).filter(sql => !newStatements.has(sql)).join('\n')}
    UPDATE schema_migrations SET version = 37;
    INSERT INTO users (user_id, display_name) VALUES ('member', '原有成员');
  `))
  await initializeLegacySchemaToV59(db, engine)
  await initializeLegacySchemaToV59(db, engine)
  expect(await db.transaction(tx => tx.rows('SELECT work_item_id FROM home_work_items'))).toEqual([])
  expect(await db.transaction(tx => tx.rows('SELECT display_name FROM users'))).toEqual([{ display_name: '原有成员' }])
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
})

test.for(migrationEngines)('upgrades v35 with globally unique display names and preserves existing users ($engine)', async ({ engine, open }, t) => {
  const db = await open()
  t.onTestFinished(() => db.close())
  const pluginTables = new Set([...managedPluginSchemaStatements(engine), ...homeWorkItemSchemaStatements(engine), ...businessDashboardSchemaStatements(engine), ...projectSkillSchemaStatements(engine)])
  await db.transaction(tx => tx.exec(`
    ${schemaStatementsV41(engine).filter(sql => !pluginTables.has(sql)).join('\n')}
    DROP INDEX IF EXISTS users_display_name_key;
    UPDATE schema_migrations SET version = 35;
    INSERT INTO users (user_id, display_name) VALUES ('member-a', '赵敏'), ('member-b', '张宁');
  `))
  const users = () => db.transaction(tx => tx.rows('SELECT * FROM users ORDER BY id'))
  const before = await users()
  await initializeLegacySchemaToV59(db, engine)
  await initializeLegacySchemaToV59(db, engine)
  expect(await users()).toEqual(before.map(row => ({
    ...row, username: `user_${row.id}`, avatar_key: null, platform_role: 'member', last_login_at: null,
  })))
  await expect(db.transaction(tx => tx.run("UPDATE users SET display_name = '赵敏' WHERE user_id = 'member-b'")))
    .rejects.toMatchObject({ code: '23505' })
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
})

test('reports existing display-name collisions without rewriting users or advancing v35', async t => {
  const db = await openPgliteConnection()
  t.onTestFinished(() => db.close())
  await db.transaction(tx => tx.exec(`
    ${schemaStatementsV41('postgres').join('\n')}
    DROP INDEX IF EXISTS users_display_name_key;
    UPDATE schema_migrations SET version = 35;
    INSERT INTO users (user_id, display_name) VALUES ('member-a', '赵敏'), ('member-b', '赵敏');
  `))
  await expect(initializeLegacySchemaToV59(db, 'postgres')).rejects.toThrow(/duplicate users\.display_name/)
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 35 }])
  expect(await db.transaction(tx => tx.rows('SELECT user_id, display_name FROM users ORDER BY id'))).toEqual([
    { user_id: 'member-a', display_name: '赵敏' }, { user_id: 'member-b', display_name: '赵敏' },
  ])
})

test('chains the v34 managed-skill, display-name and plugin migrations', async t => {
  const db = await openPgliteConnection()
  t.onTestFinished(() => db.close())
  const newTables = new Set([...managedSkillSchemaStatements('postgres'), ...managedPluginSchemaStatements('postgres'), ...homeWorkItemSchemaStatements('postgres'), ...businessDashboardSchemaStatements('postgres'), ...projectSkillSchemaStatements('postgres')])
  await db.transaction(tx => tx.exec(`
    ${schemaStatementsV41('postgres').filter(sql => !newTables.has(sql)).join('\n')}
    DROP INDEX users_display_name_key;
    UPDATE schema_migrations SET version = 34;
    INSERT INTO users (user_id, display_name) VALUES ('v34-user', '原有成员');
  `))
  await initializeLegacySchemaToV59(db, 'postgres')
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
  expect(await db.transaction(tx => tx.rows('SELECT id FROM managed_skill_spaces'))).toEqual([])
  expect(await db.transaction(tx => tx.rows('SELECT id FROM managed_plugins'))).toEqual([])
  await expect(db.transaction(tx => tx.run("INSERT INTO users (user_id, display_name) VALUES ('other', '原有成员')")))
    .rejects.toMatchObject({ code: '23505' })
})

test('resumes a v35 MySQL upgrade whose unique index committed before the version update', async () => {
  let version = 35
  // This DDL simulator models v35–v41; v42 copies records and has separate migration tests.
  const reachedV41 = new Error('Completed historical MySQL migrations')
  let alterCount = 0
  let interrupt = true
  const tx: Transaction = {
    async rows<T extends Record<string, unknown>>(sql: string) {
      if (version === 41) throw reachedV41
      const rows = sql.includes('GET_LOCK') ? [{ acquired: 1 }]
        : sql.includes('information_schema.columns') ? schemaTablesV41.flatMap(table => table.columns.map(column => ({
          table_name: table.name, column_name: column.name, is_primary: Number(column.identity ?? false),
          generated_bigint: Number(column.identity ?? false), is_required: 1,
        })))
        : sql.includes('SELECT version') ? [{ version }]
        : sql.includes('information_schema.statistics') && alterCount > 0
          ? [{ column_name: 'display_name', non_unique: 0, sub_part: null }]
          : []
      return rows as unknown as T[]
    },
    async run(sql, values) {
      expect(sql).toMatch(/UPDATE schema_migrations/)
      if (interrupt) {
        interrupt = false
        throw new Error('interrupted before updating schema version')
      }
      version = Number(values?.[0])
      return 1
    },
    async exec(sql) {
      if (sql.includes('RELEASE_LOCK')) return
      if (version === 41) throw reachedV41
      if (sql.startsWith('ALTER TABLE users')) {
        expect(sql).toContain('ADD UNIQUE INDEX users_display_name_key (display_name)')
        alterCount++
      }
    },
  }
  const db = { transaction: <T>(run: (tx: Transaction) => Promise<T>) => run(tx), async close() {} }
  await expect(initializeLegacySchemaToV59(db, 'mysql')).rejects.toThrow('interrupted before updating schema version')
  expect(version).toBe(35)
  await expect(initializeLegacySchemaToV59(db, 'mysql')).rejects.toBe(reachedV41)
  expect(alterCount).toBe(1)
  expect(version).toBe(41)
})

test('accepts the standalone CLI schema and rejects v33 without modifying data', async (t) => {
  const db = await openPgliteConnection()
  t.onTestFinished(() => db.close())
  await db.transaction(tx => tx.exec(renderDatabaseSchema('postgres').replace(/^BEGIN;|COMMIT;\s*$/g, '')))
  await initialize(db, 'postgres')
  await db.transaction(tx => tx.exec(`
    UPDATE schema_migrations SET version = 33;
    INSERT INTO workspaces (workspace_id, name) VALUES ('example', 'Existing workspace');
  `))
  await expect(initialize(db, 'postgres')).rejects.toThrow(/Incompatible database schema.*empty database/)
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 33 }])
  expect(await db.transaction(tx => tx.rows('SELECT workspace_id, name FROM workspaces')))
    .toEqual([{ workspace_id: 'example', name: 'Existing workspace' }])
})

test('rejects a current schema missing required columns or allowing unassigned conversations', async (t) => {
  const db = await openPgliteConnection()
  t.onTestFinished(() => db.close())
  await initialize(db, 'postgres')
  await db.transaction(tx => tx.exec('ALTER TABLE conversations ALTER COLUMN project_id DROP NOT NULL'))
  await expect(initialize(db, 'postgres')).rejects.toThrow(/required conversations.project_id/)
  await db.transaction(tx => tx.exec(`
    ALTER TABLE conversations ALTER COLUMN project_id SET NOT NULL;
    ALTER TABLE users DROP COLUMN display_name;
  `))
  await expect(initialize(db, 'postgres')).rejects.toThrow(/missing users.display_name/)
})

test.skipIf(!isBuiltin('node:sqlite'))('SQLite application writes remain audited after reopening a CLI-created database', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-audit-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const filename = join(root, 'store.db')
  const { DatabaseSync } = await import('node:sqlite')
  const cli = new DatabaseSync(filename)
  try { cli.exec(renderDatabaseSchema('sqlite')) } finally { cli.close() }
  const options = { databaseUrl: `sqlite:${filename}` }
  const first = await openDatabase(options)
  try {
    await withAuditUser('creator', () => first.transaction(tx => tx.exec("INSERT INTO users (user_id) VALUES ('user')")))
  } finally {
    await first.close()
  }
  const second = await openDatabase(options)
  try {
    await withAuditUser('editor', () => second.transaction(async tx => {
      await tx.exec("UPDATE users SET display_name = 'Edited' WHERE user_id = 'user'")
      expect(await readAudit(tx, 'users', 'user')).toMatchObject({ created_by_user_id: 'creator', updated_by_user_id: 'editor' })
      await tx.exec('DELETE FROM schema_migrations')
    }))
  } finally {
    await second.close()
  }
  await expect(openDatabase(options)).rejects.toThrow(/Incompatible database schema.*empty database/)
})

test('MySQL releases the schema lock and does not mark an interrupted install complete', async () => {
  const writes: string[] = []
  const tx: Transaction = {
    async rows<T extends Record<string, unknown>>(sql: string) {
      return (sql.includes('GET_LOCK') ? [{ acquired: 1 }] : []) as unknown as T[]
    },
    async run() { throw new Error('unexpected write') },
    async exec(sql) {
      writes.push(sql)
      if (sql.startsWith('ALTER TABLE')) throw new Error('simulated DDL error')
    },
  }
  const db = { transaction: <T>(run: (tx: Transaction) => Promise<T>) => run(tx), async close() {} }
  await expect(initialize(db, 'mysql')).rejects.toThrow('simulated DDL error')
  expect(writes.at(-1)).toContain('RELEASE_LOCK')
  expect(writes.some(sql => sql.startsWith('INSERT INTO schema_migrations'))).toBe(false)
})

test('MySQL releases the schema lock and leaves a v33 database untouched', async () => {
  const writes: string[] = []
  const tx: Transaction = {
    async rows<T extends Record<string, unknown>>(sql: string) {
      const rows = sql.includes('GET_LOCK') ? [{ acquired: 1 }]
        : sql.includes('information_schema.columns') ? [{ table_name: 'schema_migrations', column_name: 'version' }]
        : [{ version: 33 }]
      return rows as unknown as T[]
    },
    async run() { throw new Error('unexpected write') },
    async exec(sql) { writes.push(sql) },
  }
  const db = { transaction: <T>(run: (tx: Transaction) => Promise<T>) => run(tx), async close() {} }
  await expect(initialize(db, 'mysql')).rejects.toThrow(/Incompatible database schema.*empty database/)
  expect(writes).toEqual(['ROLLBACK', expect.stringContaining('RELEASE_LOCK')])
})
