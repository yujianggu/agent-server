import { deepStrictEqual, doesNotMatch, equal, match, rejects, throws } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { renderDatabaseSchema, schemaStatements, schemaTables, schemaVersion } from './index.mjs'
import { postgresStatements } from './postgres.mjs'

const auditFields = ['created_at', 'updated_at', 'created_by_user_id', 'updated_by_user_id']
const tables = schemaTables.map(({ name }) => name).sort()

test('the single-platform model has no workspace storage and preserves direct ownership', () => {
  equal(schemaVersion, 85)
  for (const engine of ['postgres', 'mysql', 'sqlite']) {
    doesNotMatch(renderDatabaseSchema(engine), /\b(?:workspace_id|workspace_memberships|workspaces)\b/, engine)
  }
  const conversation = schemaTables.find(table => table.name === 'conversations')
  const project = conversation.constraints.find(key => key.references?.table === 'projects')
  deepStrictEqual(project.columns, ['project_id', 'owner_id'])
  deepStrictEqual(project.references.columns, ['id', 'owner_user_id'])
  const historicalProject = conversation.constraints.find(key => key.columns?.includes('removed_project_id'))
  deepStrictEqual(historicalProject?.columns, ['removed_project_id', 'owner_id'])
  deepStrictEqual(historicalProject?.references.columns, ['id', 'owner_user_id'])
  const scheduledTask = schemaTables.find(table => table.name === 'scheduled_tasks')
  const scheduledConversation = scheduledTask.constraints.find(key => key.references?.table === 'conversations')
  deepStrictEqual(scheduledConversation.columns, ['conversation_id', 'owner_id'])
  deepStrictEqual(scheduledConversation.references.columns, ['id', 'owner_id'])
})

test('managed versions keep confirmation metadata without manual trial fields', () => {
  const { columns } = schemaTables.find(table => table.name === 'managed_package_versions')
  for (const field of ['scenario', 'trial_result']) equal(columns.some(column => column.name === field), false)
  for (const field of ['confirmed_by', 'confirmed_at']) equal(columns.find(column => column.name === field)?.nullable, false)
})

test('package deletion reserves its identity until cleanup and cannot reuse a SQLite row ID', () => {
  const packages = schemaTables.find(table => table.name === 'managed_packages')
  equal(packages.sqliteAutoincrement, true)
  for (const name of ['deleting_at', 'draft_commit', 'draft_started_at']) equal(packages.columns.find(column => column.name === name)?.nullable, true)
  for (const engine of ['postgres', 'mysql', 'sqlite']) {
    match(renderDatabaseSchema(engine), /managed_packages_lifecycle_check/)
  }
})

test('market credentials only have encrypted storage on official sources', () => {
  const sources = schemaTables.find(table => table.name === 'market_sources')
  deepStrictEqual(sources.columns.find(column => column.name === 'git_credential_ciphertext'),
    { name: 'git_credential_ciphertext', type: 'text', nullable: true })
  for (const engine of ['postgres', 'mysql', 'sqlite']) {
    match(renderDatabaseSchema(engine), /market_sources_official_credential_check/)
  }
})

test('package kinds are explicit and each creator owns a code per kind', () => {
  equal(tables.includes('managed_skill_spaces'), false)
  const packages = schemaTables.find(table => table.name === 'managed_packages')
  for (const name of ['managed_packages', 'managed_package_versions', 'managed_package_releases',
    'managed_package_installations', 'package_install_git_operations']) {
    const model = schemaTables.find(table => table.name === name)
    const kind = model.columns.find(column => column.name === 'package_kind')
    equal(kind.nullable, false)
    equal(kind.default, undefined)
  }
  equal(packages.columns.some(column => ['owner_user_id', 'package_id'].includes(column.name)), false)
  deepStrictEqual(packages.indexes[0].columns, ['package_kind', 'created_by_user_id', 'archived_at', 'updated_at DESC', 'package_code'])
  const byCode = packages.constraints.find(key => key.kind === 'unique' && key.columns.includes('created_by_user_id'))
  deepStrictEqual(byCode.columns, ['package_kind', 'created_by_user_id', 'package_code'])
  const author = packages.constraints.find(key => key.kind === 'foreign' && key.columns.includes('created_by_user_id'))
  deepStrictEqual(author?.references, { table: 'users', columns: ['user_id'] })
})

test('market cards and installations verify the package kind, identity and code', () => {
  for (const name of ['managed_package_versions', 'managed_package_releases', 'managed_package_installations']) {
    const table = schemaTables.find(entry => entry.name === name)
    const withCode = name === 'managed_package_installations'
    deepStrictEqual(table.columns.find(column => column.name === 'package_id'), { name: 'package_id', type: 'bigint', nullable: withCode })
    const key = table.constraints.find(item => item.references?.table === 'managed_packages')
    const code = withCode ? ['package_code'] : []
    deepStrictEqual(key?.columns, ['package_kind', 'package_id', ...code])
    deepStrictEqual(key?.references.columns, ['package_kind', 'id', ...code])
  }
  const cards = schemaTables.find(table => table.name === 'market_items')
  for (const kind of ['skill', 'plugin']) {
    const key = cards.constraints.find(item => item.references?.table === 'managed_packages' && item.columns.includes(kind + '_id'))
    deepStrictEqual(key?.columns, ['kind', kind + '_id', kind + '_code'])
    deepStrictEqual(key?.references.columns, ['package_kind', 'id', 'package_code'])
  }
  const mysql = renderDatabaseSchema('mysql')
  match(mysql, /`_package_install_system_key` VARCHAR\(255\) GENERATED ALWAYS AS .*THEN `package_code`/)
  match(mysql, /UNIQUE INDEX `package_install_system_key` ON `managed_package_installations` \(`package_kind`, `_package_install_system_key`\)/)
})

test('PostgreSQL schema renders UTC timestamps and seeds them independently of session time zone', async () => {
  const ddl = renderDatabaseSchema('postgres')
  equal(ddl.match(/TIMESTAMPTZ|TIMESTAMP(?:\(\d\))? WITH TIME ZONE/i)?.[0], undefined)
  const db = new PGlite()
  try {
    await db.exec("SET TIME ZONE 'Pacific/Honolulu'")
    await db.exec(ddl)
    await db.exec("INSERT INTO users (user_id) VALUES ('utc-user')")
    const { rows } = await db.query(`
      SELECT 'marker' AS kind, abs(extract(epoch FROM clock_timestamp() - (created_at AT TIME ZONE 'UTC'))) < 10 AS recent
      FROM schema_migrations
      UNION ALL
      SELECT 'user', abs(extract(epoch FROM clock_timestamp() - (created_at AT TIME ZONE 'UTC'))) < 10
      FROM users ORDER BY kind
    `)
    deepStrictEqual(rows, [{ kind: 'marker', recent: true }, { kind: 'user', recent: true }])
  } finally {
    await db.close()
  }
})

test('work directories have independent record identities and common audit fields', () => {
  const table = schemaTables.find(table => table.name === 'server_work_directories')
  deepStrictEqual(table.columns.map(column => column.name), ['id', 'dir_type_code', 'directory_path', ...auditFields])
  equal(table.constraints.some(constraint => constraint.kind === 'unique'), false)
})

test('project relationships reference the generated bigint project identity and preserve ownership', () => {
  const projects = schemaTables.find(table => table.name === 'projects')
  equal(projects.columns.some(column => column.name === 'project_id'), false)
  deepStrictEqual(projects.columns.find(column => column.name === 'id'),
    { name: 'id', type: 'bigint', nullable: false, identity: true })
  equal(projects.constraints.some(key => key.kind === 'unique' && key.columns.join() === 'id,owner_user_id'), true)
  equal(tables.includes('project_memberships'), false)
  deepStrictEqual(projects.columns.find(column => column.name === 'owner_user_id'),
    { name: 'owner_user_id', type: 'text', nullable: false, limit: 128 })

  for (const name of ['conversations', 'project_catalog_items', 'project_library_files', 'project_pins', 'managed_package_installations']) {
    const table = schemaTables.find(table => table.name === name)
    equal(table.columns.find(column => column.name === 'project_id').type, 'bigint', name)
    const reference = table.constraints.find(key => key.references?.table === 'projects')
    const ownerScoped = name === 'project_pins' || name === 'conversations'
    deepStrictEqual(reference.references.columns, ownerScoped ? ['id', 'owner_user_id'] : ['id'], name)
  }
  const conversations = schemaTables.find(table => table.name === 'conversations')
  equal(conversations.columns.find(column => column.name === 'removed_project_id').type, 'bigint')
})

test('conversation relationships use the generated bigint identity', () => {
  const conversation = schemaTables.find(table => table.name === 'conversations')
  equal(conversation.columns.some(column => column.name === 'conversation_id'), false)
  equal(conversation.sqliteAutoincrement, true)
  for (const table of schemaTables) {
    const reference = table.columns.find(column => column.name === 'conversation_id')
    if (reference) equal(reference.type, 'bigint', table.name)
    for (const key of table.constraints.filter(key => key.references?.table === 'conversations')) {
      deepStrictEqual(key.columns, table.name === 'scheduled_tasks' ? ['conversation_id', 'owner_id'] : ['conversation_id'], table.name)
      deepStrictEqual(key.references.columns, table.name === 'scheduled_tasks' ? ['id', 'owner_id'] : ['id'], table.name)
    }
  }
  equal(tables.includes('conversation_legacy_ids'), false)
})

test('expert relationships reference the generated bigint identity', () => {
  const experts = schemaTables.find(table => table.name === 'experts')
  equal(experts.columns.some(column => column.name === 'expert_id'), false)

  const expertReferences = ['expert_pins', 'expert_revisions', 'expert_shares', 'expert_market_listings',
    'expert_market_installs', 'expert_availability_events', 'turns', 'conversations']
  for (const name of expertReferences) {
    const column = name === 'conversations' ? 'default_expert_id' : 'expert_id'
    const table = schemaTables.find(table => table.name === name)
    equal(table.columns.find(field => field.name === column)?.type, 'bigint', name)
  }

  for (const table of schemaTables) {
    for (const key of table.constraints.filter(key => key.references?.table === 'experts')) {
      deepStrictEqual(key.columns, [table.name === 'conversations' ? 'default_expert_id' : 'expert_id'], table.name)
      deepStrictEqual(key.references.columns, ['id'], table.name)
    }
  }

  const currentRevision = experts.constraints.find(key => key.references?.table === 'expert_revisions')
  deepStrictEqual(currentRevision.columns, ['id', 'version'])
  deepStrictEqual(currentRevision.references.columns, ['expert_id', 'version'])
  equal(currentRevision.deferred, true)
  equal(tables.includes('expert_legacy_ids'), false)
})

test('expert tables use portable UTC timestamps', () => {
  const portableTables = new Set(['expert_pins', 'expert_revisions', 'experts', 'expert_shares',
    'expert_market_listings', 'expert_market_installs', 'expert_availability_events'])
  const expertTables = schemaTables.filter(table => portableTables.has(table.name))
  const postgres = postgresStatements(expertTables).join('\n')
  doesNotMatch(postgres, /TIMESTAMPTZ/)
  match(postgres, /"removed_at" TIMESTAMP\(3\)/)
  const mysqlExperts = schemaStatements('mysql').find(sql => sql.includes('CREATE TABLE `experts`'))
  match(mysqlExperts, /`version` INT,\n/)
  match(mysqlExperts, /`removed_at` DATETIME\(3\)/)
})

const libraryResources = {
  library_sources: 'source_id', library_spaces: 'space_id', library_items: 'item_id', library_item_versions: 'version_id',
}

test('library relationships reference numeric resource primary keys and keep file keys separate', () => {
  for (const [name, legacyColumn] of Object.entries(libraryResources)) {
    const resource = schemaTables.find(table => table.name === name)
    equal(resource.columns.some(column => column.name === legacyColumn), false, name)
    equal(resource.sqliteAutoincrement, true, name)
  }
  for (const table of schemaTables) {
    for (const key of table.constraints.filter(key => libraryResources[key.references?.table])) {
      const parentIdentity = key.references.columns.indexOf('id')
      equal(parentIdentity >= 0, true, key.name)
      equal(table.columns.find(field => field.name === key.columns[parentIdentity]).type, 'bigint', key.name)
    }
  }
  const file = schemaTables.find(table => table.name === 'message_files')
  deepStrictEqual(file.columns.find(column => column.name === 'file_id'),
    { name: 'file_id', type: 'text', nullable: true, limit: 36 })
  equal(file.columns.find(column => column.name === 'library_version_id').type, 'bigint')
  const version = schemaTables.find(table => table.name === 'library_item_versions')
  deepStrictEqual(version.columns.find(column => column.name === 'blob_key'),
    { name: 'blob_key', type: 'text', nullable: true, limit: 36 })
  const alias = schemaTables.find(table => table.name === 'library_legacy_ids')
  equal(alias.constraints.some(key => key.kind === 'unique' && key.columns.join() === 'resource_type,legacy_id'), true)
})

test('business dashboards use generated folder and report identities with scoped aliases', () => {
  const folder = schemaTables.find(table => table.name === 'business_dashboard_folders')
  const report = schemaTables.find(table => table.name === 'business_dashboard_reports')
  const pins = schemaTables.find(table => table.name === 'business_dashboard_pins')
  equal(folder.columns.some(column => column.name === 'folder_id'), false)
  equal(report.columns.some(column => column.name === 'report_id'), false)
  equal(folder.sqliteAutoincrement, true)
  equal(report.sqliteAutoincrement, true)
  equal(report.columns.find(column => column.name === 'folder_id').type, 'bigint')
  equal(pins.columns.find(column => column.name === 'report_id').type, 'bigint')
  deepStrictEqual(report.constraints.find(key => key.references?.table === folder.name).references.columns, ['id'])
  deepStrictEqual(pins.constraints.find(key => key.references?.table === report.name).references.columns, ['id'])

  const alias = schemaTables.find(table => table.name === 'business_dashboard_legacy_ids')
  deepStrictEqual(alias.columns.find(column => column.name === 'legacy_id'),
    { name: 'legacy_id', type: 'text', nullable: false, limit: 36 })
  deepStrictEqual(alias.constraints.filter(key => key.kind === 'foreign').map(key => [key.references.table, key.onDelete]),
    [[folder.name, 'cascade'], [report.name, 'cascade']])
})

test('installation codes are unique per user or project, and ordered Git requests are indexed by code', () => {
  const installed = schemaTables.find(table => table.name === 'managed_package_installations')
  const operations = schemaTables.find(table => table.name === 'package_install_git_operations')
  for (const table of [installed, operations]) {
    deepStrictEqual(table.columns.find(column => column.name === 'package_code'),
      { name: 'package_code', type: 'text', nullable: table === operations, limit: 255 })
  }
  const byCode = installed.constraints.filter(key => key.kind === 'unique' && key.columns.includes('package_code'))
  deepStrictEqual(byCode.map(key => key.columns), [['package_kind', 'user_id', 'package_code'], ['package_kind', 'project_id', 'package_code']])
  const ordered = operations.indexes.find(index => index.columns.includes('package_code'))
  equal(ordered.unique, false)
  deepStrictEqual(ordered.columns, ['package_kind', 'scope_type', 'scope_id', 'package_code', 'id'])
  for (const engine of ['postgres', 'mysql', 'sqlite']) {
    const sql = renderDatabaseSchema(engine)
    for (const key of [...byCode, ordered]) match(sql, new RegExp(key.name))
    match(sql, /'download'/)
  }
})

test('scheduled tasks and Git operations use their generated primary keys', () => {
  const task = schemaTables.find(table => table.name === 'scheduled_tasks')
  const runs = schemaTables.find(table => table.name === 'scheduled_task_runs')
  const operations = schemaTables.find(table => table.name === 'package_install_git_operations')
  equal(task.columns.some(column => column.name === 'task_id'), false)
  equal(task.sqliteAutoincrement, true)
  equal(runs.columns.find(column => column.name === 'task_id').type, 'bigint')
  deepStrictEqual(runs.constraints.find(key => key.references?.table === task.name).references.columns,
    ['id', 'conversation_id'])
  equal(operations.columns.some(column => column.name === 'operation_id'), false)
  equal(operations.sqliteAutoincrement, true)

  const alias = schemaTables.find(table => table.name === 'scheduled_task_legacy_ids')
  deepStrictEqual(alias.columns.find(column => column.name === 'legacy_task_id'),
    { name: 'legacy_task_id', type: 'text', nullable: false, limit: 36 })
  const reference = alias.constraints.find(key => key.references?.table === task.name)
  deepStrictEqual(reference.references.columns, ['id'])
  equal(reference.onDelete, 'cascade')
})

test('dashboards, scheduled tasks and package installation operations store UTC milliseconds', () => {
  const records = schemaTables.filter(table => /^(business_dashboard_|scheduled_task)|^package_install_git_operations$/.test(table.name))
  const ddl = postgresStatements(records).join('\n')
  doesNotMatch(ddl, /TIMESTAMPTZ|WITH TIME ZONE/i)
  for (const column of ['created_at', 'updated_at', 'started_at', 'start_at', 'next_run_at', 'next_attempt_at']) {
    match(ddl, new RegExp(`"${column}" TIMESTAMP\\(3\\)`))
  }
})

test('work items, expert folders and market items use their generated bigint keys', () => {
  const model = name => schemaTables.find(table => table.name === name)
  for (const [name, removed, aliases] of [
    ['home_work_items', 'work_item_id', 'home_work_item_legacy_ids'],
    ['expert_folders', 'folder_id', 'expert_folder_legacy_ids'],
    ['market_items', 'item_id', 'market_item_legacy_ids'],
  ]) {
    equal(model(name).columns.some(column => column.name === removed), false)
    equal(model(name).sqliteAutoincrement, true)
    const mapping = model(aliases).constraints.find(key => key.references?.table === name)
    equal(mapping.references.columns.at(-1), 'id')
    equal(mapping.onDelete, 'cascade')
  }
  for (const [name, column] of [['experts', 'folder_id'],
    ['managed_package_installations', 'repository_item_id']]) {
    equal(model(name).columns.find(field => field.name === column).type, 'bigint')
  }
  const changed = new Set(['home_work_items', 'home_work_item_legacy_ids', 'expert_folders', 'expert_folder_legacy_ids',
    'experts', 'market_items', 'market_item_legacy_ids', 'managed_package_installations'])
  doesNotMatch(postgresStatements(schemaTables.filter(table => changed.has(table.name))).join('\n'),
    /TIMESTAMPTZ|WITH TIME ZONE/i)
})

const seed = `
INSERT INTO users (user_id, display_name) VALUES ('member', '市场成员');
INSERT INTO business_system_categories (category_id, name) VALUES ('delivery', '交付');
`

test('PostgreSQL schema creates 74 tables with a single id primary key and audit columns', async () => {
  equal(tables.length, 74)
  const db = new PGlite()
  try {
    await db.exec(renderDatabaseSchema('postgres'))
    const primary = await db.query(`
      SELECT t.table_name, array_agg(k.column_name::text ORDER BY k.ordinal_position) AS columns
      FROM information_schema.table_constraints t
      JOIN information_schema.key_column_usage k USING (constraint_catalog, constraint_schema, constraint_name, table_catalog, table_schema, table_name)
      WHERE t.table_schema = current_schema() AND t.constraint_type = 'PRIMARY KEY'
      GROUP BY t.table_name ORDER BY t.table_name`)
    deepStrictEqual(primary.rows, tables.map(table_name => ({ table_name, columns: ['id'] })))
    const generated = await db.query(`
      SELECT table_name FROM information_schema.columns WHERE table_schema = current_schema()
        AND column_name = 'id' AND data_type = 'bigint' AND is_identity = 'YES'
      ORDER BY table_name`)
    deepStrictEqual(generated.rows.map(row => row.table_name), tables)
    const audit = await db.query(`
      SELECT count(*)::integer AS count FROM information_schema.columns
      WHERE table_schema = current_schema() AND column_name = ANY($1::text[])`, [auditFields])
    equal(audit.rows[0].count, 4 * tables.length)
    await db.exec(seed)
    await rejects(db.exec("INSERT INTO users (user_id, display_name) VALUES ('other', '市场成员')"), { code: '23505' })
    await rejects(db.exec("INSERT INTO business_system_categories (category_id, name) VALUES ('delivery', '重复')"), { code: '23505' })
    await rejects(db.exec("INSERT INTO business_systems (system_id, category_id, name) VALUES ('platform', 'missing', '平台')"), { code: '23503' })
  } finally {
    await db.close()
  }
})

test('SQLite creates the same 74 primary keys and enforces natural keys and foreign keys', () => {
  const inspect = `WITH app_tables AS (SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%')
    SELECT t.name AS table_name,
      (SELECT group_concat(name) FROM pragma_table_info(t.name) WHERE pk > 0) AS key_columns,
      (SELECT type FROM pragma_table_info(t.name) WHERE pk = 1) AS key_type,
      (SELECT count(*) FROM pragma_table_info(t.name) WHERE name IN (${auditFields.map(name => `'${name}'`).join(',')})) AS audit_count
    FROM app_tables t ORDER BY t.name;`
  const schema = renderDatabaseSchema('sqlite')
  const execute = (query) => execFileSync('sqlite3', ['-json', ':memory:'], {
    input: '.bail on\n' + schema + '\n' + seed + '\n' + query, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  })
  deepStrictEqual(JSON.parse(execute(inspect)), tables.map(table_name => ({ table_name, key_columns: 'id', key_type: 'INTEGER', audit_count: 4 })))
  throws(() => execute("INSERT INTO users (user_id, display_name) VALUES ('other', '市场成员');"), /UNIQUE constraint failed: users\.display_name/)
  match(renderDatabaseSchema('mysql'), /CREATE UNIQUE INDEX `users_display_name_key` ON `users` \(`display_name`\);/)
  throws(() => execute("INSERT INTO business_system_categories (category_id, name) VALUES ('delivery', '重复');"), /UNIQUE constraint failed/)
  throws(() => execute("INSERT INTO business_systems (system_id, category_id, name) VALUES ('platform', 'missing', '平台');"), /FOREIGN KEY constraint failed/)
})

const projectFixtures = `
INSERT INTO users (user_id, display_name) VALUES ('other-user', '项目成员');
INSERT INTO projects (name, owner_user_id, personal_owner_id) VALUES
  ('个人聊天', 'member', 'member'), ('个人聊天', 'other-user', 'other-user'),
  ('项目一', 'member', NULL), ('项目二', 'member', NULL);
INSERT INTO conversations (owner_id, project_id, title, provider_id)
VALUES ('member', (SELECT id FROM projects WHERE personal_owner_id = 'member'), '聊天', 'codex');
`

const libraryFixtures = `
INSERT INTO library_sources (id, kind) VALUES (21, 'model'), (22, 'bos');
INSERT INTO library_spaces (id, source_id, name, name_key) VALUES (31, 21, 'Model', 'model');
INSERT INTO library_items (id, source_id, name, item_type) VALUES (41, 21, 'Doc', 'text'), (42, 22, 'BOS doc', 'text');
INSERT INTO library_item_versions (id, item_id, revision, name, can_read)
VALUES (51, 41, 'hash1', 'Doc', TRUE), (52, 42, 'hash2', 'BOS doc', TRUE);
UPDATE library_items SET version_id = 51 WHERE id = 41;
INSERT INTO library_space_items (source_id, space_id, item_id) VALUES (21, 31, 41);
INSERT INTO messages (conversation_id, message_id, message_seq, role, body)
SELECT id, '6cce8105-3c78-427b-99df-6bfaaa1d7977', 1, 'user', 'library message' FROM conversations;
INSERT INTO message_files (conversation_id, message_id, position, kind, file_id, library_version_id)
SELECT conversation_id, message_id, 0, 'library-version', NULL, 51 FROM messages;
INSERT INTO message_files (conversation_id, message_id, position, kind, file_id, library_version_id)
SELECT conversation_id, message_id, 1, 'library', 'f04eba29-d455-44d5-9a34-1d39856a9aa0', NULL FROM messages;
`

const libraryConstraints = [
  ['UPDATE library_items SET version_id = 52 WHERE id = 41', '23503', /FOREIGN KEY constraint failed/],
  ['UPDATE library_space_items SET item_id = 42', '23503', /FOREIGN KEY constraint failed/],
  ["UPDATE message_files SET library_version_id = 999 WHERE kind = 'library-version'", '23503', /FOREIGN KEY constraint failed/],
  ["UPDATE message_files SET file_id = 'f04eba29-d455-44d5-9a34-1d39856a9aa0' WHERE kind = 'library-version'",
    '23514', /CHECK constraint failed/],
  ["UPDATE message_files SET file_id = NULL WHERE kind = 'library'", '23514', /CHECK constraint failed/],
]

test('numeric library references preserve source and version ownership checks', async () => {
  const db = new PGlite()
  const fixtures = seed + projectFixtures + libraryFixtures
  try {
    await db.exec(renderDatabaseSchema('postgres') + fixtures)
    for (const [sql, code] of libraryConstraints) await rejects(db.exec(sql), { code }, sql)
  } finally {
    await db.close()
  }
  const schema = renderDatabaseSchema('sqlite')
  const execute = query => execFileSync('sqlite3', [':memory:'], {
    input: '.bail on\n' + schema + fixtures + query + ';', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  })
  for (const [sql, , pattern] of libraryConstraints) throws(() => execute(sql), pattern, sql)
})

const projectConstraints = [
  ['UPDATE conversations SET project_id = NULL', '23502', /NOT NULL constraint failed/],
  ["UPDATE conversations SET project_id = (SELECT id FROM projects WHERE personal_owner_id = 'other-user')",
    '23503', /FOREIGN KEY constraint failed/],
  ["UPDATE conversations SET removed_project_id = (SELECT id FROM projects WHERE personal_owner_id = 'other-user')",
    '23503', /FOREIGN KEY constraint failed/],
  [`INSERT INTO scheduled_tasks (owner_id, conversation_id, name, prompt, frequency, start_at, time_zone, status)
    SELECT 'other-user', id, '定时任务', '提醒', 'once', created_at, 'UTC', 'paused' FROM conversations`,
    '23503', /FOREIGN KEY constraint failed/],
  ["INSERT INTO projects (name, owner_user_id, personal_owner_id) VALUES ('个人聊天', 'member', 'member')",
    '23505', /UNIQUE constraint failed/],
  ["INSERT INTO projects (name, owner_user_id) VALUES ('项目三', 'missing-user')",
    '23503', /FOREIGN KEY constraint failed/],
  ["UPDATE projects SET personal_owner_id = 'other-user' WHERE name = '项目一'", '23514', /CHECK constraint failed/],
  ["INSERT INTO project_pins (project_id, user_id) SELECT id, 'other-user' FROM projects WHERE name = '项目一'",
    '23503', /FOREIGN KEY constraint failed/],
  ["UPDATE projects SET removed_at = created_at WHERE personal_owner_id = 'member'", '23514', /CHECK constraint failed/],
]

test('PostgreSQL enforces conversation project ownership and one personal project per user', async () => {
  const db = new PGlite()
  try {
    await db.exec(renderDatabaseSchema('postgres'))
    await db.exec(seed + projectFixtures)
    for (const [sql, code] of projectConstraints) await rejects(db.exec(sql), { code }, sql)
  } finally {
    await db.close()
  }
})

test('SQLite enforces the same project constraints and MySQL emits the corresponding keys', () => {
  const schema = renderDatabaseSchema('sqlite')
  const execute = query => execFileSync('sqlite3', [':memory:'], {
    input: '.bail on\n' + schema + seed + projectFixtures + query + ';', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  })
  for (const [sql, , pattern] of projectConstraints) throws(() => execute(sql), pattern, sql)
  const mysql = renderDatabaseSchema('mysql')
  const [conversations] = mysql.split('CREATE TABLE `conversations` (')[1].split('ENGINE=InnoDB')
  match(conversations, /`project_id` BIGINT NOT NULL/)
  match(mysql, /FOREIGN KEY \(`project_id`, `owner_id`\) REFERENCES `projects` \(`id`, `owner_user_id`\)/)
  match(mysql, /UNIQUE \(`personal_owner_id`\)/)
  match(mysql, /FOREIGN KEY \(`personal_owner_id`\) REFERENCES `users` \(`user_id`\)/)
  match(mysql, /FOREIGN KEY \(`project_id`, `user_id`\) REFERENCES `projects` \(`id`, `owner_user_id`\)/)
})

test('SQLite allocates a different conversation ID after deletion', () => {
  const output = execFileSync('sqlite3', ['-json', ':memory:'], {
    input: `.bail on\n${renderDatabaseSchema('sqlite')}${seed}${projectFixtures}
      DELETE FROM conversations;
      INSERT INTO conversations (owner_id, project_id, title, provider_id)
      SELECT 'member', id, '新聊天', 'codex' FROM projects WHERE personal_owner_id = 'member';
      SELECT id FROM conversations;`,
    encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  })
  deepStrictEqual(JSON.parse(output), [{ id: 2 }])
})

function marketFixtures(engine) {
  const time = engine === 'postgres' ? "'2026-12-07T00:00:00Z'" : '1796601600000'
  const tags = engine === 'postgres' ? "'{}'" : "'[]'"
  return `INSERT INTO market_sources (source_code, kind, name, git_provider, repo_url, default_branch,
      created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ('supply-quality', 'skill', '供应质量', 'gitlab', 'https://git.example/market/catalog', 'main',
      ${time}, ${time}, 'system', 'system');
    INSERT INTO market_items (source_code, kind, skill_code, title, summary, tags, repo_path,
      created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ('supply-quality', 'skill', 'review', '检验', '检验指南', ${tags}, 'skills/Check',
      ${time}, ${time}, 'system', 'system'),
      ('supply-quality', 'skill', 'inspect', '检验', '检验指南', ${tags}, 'skills/check',
      ${time}, ${time}, 'system', 'system');`
}

function copyMarketSource(sourceCode, name) {
  return `INSERT INTO market_sources (source_code, name, git_provider, repo_url, default_branch,
    created_at, updated_at, created_by_user_id, updated_by_user_id)
    SELECT ${sourceCode}, ${name}, git_provider, repo_url, default_branch, created_at, updated_at,
      created_by_user_id, updated_by_user_id FROM market_sources WHERE source_code = 'supply-quality'`
}

const sameCodeDifferentSources = `
  ${copyMarketSource("'second-source'", "'其他来源'")};
  UPDATE market_sources SET kind = 'skill' WHERE source_code = 'second-source';
  UPDATE market_items SET source_code = 'second-source', skill_code = 'review' WHERE skill_code = 'inspect';
  SELECT source_code, skill_code FROM market_items ORDER BY source_code`
const independentCodes = [
  { source_code: 'second-source', skill_code: 'review' },
  { source_code: 'supply-quality', skill_code: 'review' },
]

const marketConstraintCases = [
  ["UPDATE market_items SET skill_code = 'review' WHERE skill_code = 'inspect'", '23505', /UNIQUE constraint failed/],
  ["UPDATE market_items SET skill_code = 'review', status = 'unlisted', published_at = created_at WHERE skill_code = 'inspect'",
    '23505', /UNIQUE constraint failed/],
  ["UPDATE market_items SET skill_code = NULL", '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET skill_code = ' '", '23514', /CHECK constraint failed/],
  [`UPDATE market_items SET skill_code = '${'a'.repeat(256)}'`, '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET kind = 'plugin'", '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET repo_path = 'skills/Check' WHERE repo_path = 'skills/check'", '23505', /UNIQUE constraint failed/],
  ["UPDATE market_items SET kind = 'plugin', skill_code = NULL", '23503', /FOREIGN KEY constraint failed/],
  ["DELETE FROM market_sources WHERE source_code = 'supply-quality'", '23503', /FOREIGN KEY constraint failed/],
  [copyMarketSource('source_code', "'其他名称'"), '23505', /UNIQUE constraint failed: market_sources.source_code/],
  [copyMarketSource("'same-name'", 'name'), '23505', /UNIQUE constraint failed: market_sources\.name\b/],
  ["UPDATE market_sources SET git_provider = 'bitbucket'", '23514', /CHECK constraint failed/],
  ["UPDATE market_sources SET source_code = 'UPPER'", '23514', /CHECK constraint failed/],
  ["UPDATE market_sources SET kind = 'other'", '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET kind = 'book'", '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET status = 'published'", '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET published_at = created_at", '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET repo_path = NULL", '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET repo_path_type = NULL", '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET repo_ref_type = 'branch'", '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET repo_path = '', repo_path_type = 'file'", '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET category = '研发工具'", '23514', /CHECK constraint failed/],
]

test('PostgreSQL enforces global source codes, typed sources and repository path and state constraints', async () => {
  const db = new PGlite()
  try {
    await db.exec(renderDatabaseSchema('postgres'))
    await db.exec(seed + marketFixtures('postgres'))
    for (const [sql, code] of marketConstraintCases) await rejects(db.exec(sql), { code }, sql)
    await db.exec("UPDATE market_items SET status = 'published', published_at = created_at")
    await db.exec("UPDATE market_items SET status = 'unlisted'")
    const result = await db.query('SELECT status, repo_path FROM market_items ORDER BY id')
    deepStrictEqual(result.rows, [
      { status: 'unlisted', repo_path: 'skills/Check' }, { status: 'unlisted', repo_path: 'skills/check' },
    ])
    deepStrictEqual((await db.exec(sameCodeDifferentSources)).at(-1).rows, independentCodes)
  } finally {
    await db.close()
  }
})

test('SQLite enforces the same market constraints and MySQL uses a byte-sensitive repository path', () => {
  const schema = renderDatabaseSchema('sqlite')
  const execute = query => execFileSync('sqlite3', ['-json', ':memory:'], {
    input: '.bail on\n' + schema + seed + marketFixtures('sqlite') + query + ';', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  })
  deepStrictEqual(JSON.parse(execute('SELECT repo_path FROM market_items ORDER BY id')), [
    { repo_path: 'skills/Check' }, { repo_path: 'skills/check' },
  ])
  deepStrictEqual(JSON.parse(execute(sameCodeDifferentSources)), independentCodes)
  for (const [sql, , pattern] of marketConstraintCases) throws(() => execute(sql), pattern, sql)
  const cards = schemaTables.find(table => table.name === 'market_items')
  deepStrictEqual(cards.columns.find(column => column.name === 'skill_code'), { name: 'skill_code', type: 'text', nullable: true, limit: 255 })
  match(renderDatabaseSchema('mysql'), /UNIQUE \(`source_code`, `skill_code`\)/)
  match(renderDatabaseSchema('mysql'), /`repo_path` VARBINARY\(1024\) DEFAULT ''/)
  match(renderDatabaseSchema('mysql'), /CONSTRAINT `market_sources_name_key` UNIQUE \(`name`\)/)
})

test('audit actor columns use the same bounded text type as users.user_id', () => {
  const userId = schemaTables.find(t => t.name === 'users').columns.find(c => c.name === 'user_id')
  equal(userId.limit, 128)
  const mysql = renderDatabaseSchema('mysql')
  for (const name of ['created_by_user_id', 'updated_by_user_id']) {
    for (const table of schemaTables) {
      const actor = table.columns.find(c => c.name === name)
      equal(actor.type, userId.type, table.name)
      equal(actor.limit, userId.limit, table.name)
    }
    equal(mysql.split('`' + name + '` VARCHAR(128)').length - 1, tables.length)
  }
})

test('standalone schemas require no audit functions or triggers', () => {
  for (const engine of ['postgres', 'mysql', 'sqlite']) {
    const routines = schemaStatements(engine).filter(sql => /\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?(?:TRIGGER|FUNCTION)\b/i.test(sql))
    const operations = engine === 'mysql' ? ['insert', 'update', 'insert', 'update'] : []
    equal(routines.length, operations.length, engine)
    for (const [index, operation] of operations.entries()) {
      const routine = routines[index]
      if (index >= 2) {
        match(routine, /user_resource_changes_owner_check_/)
        match(routine, /NEW\.`user_id` = '_system' AND NEW\.`owner_user_id` IS NULL/)
        match(routine, /NEW\.`resource_type` IN \('skill', 'plugin'\)/)
        match(routine, /NEW\.`owner_user_id` = NEW\.`user_id`/)
        match(routine, /SIGNAL SQLSTATE '45000'/)
        continue
      }
      match(routine, new RegExp('CREATE TRIGGER `package_install_scope_check_' + operation + '` BEFORE ' + operation.toUpperCase() + ' ON `managed_package_installations`'))
      match(routine, /NEW\.`scope_type` = 'user' AND NEW\.`user_id` IS NOT NULL AND NEW\.`project_id` IS NULL/)
      match(routine, /NEW\.`scope_type` = 'project' AND NEW\.`user_id` IS NULL AND NEW\.`project_id` IS NOT NULL/)
      match(routine, /NEW\.`scope_type` = 'system' AND NEW\.`user_id` IS NULL AND NEW\.`project_id` IS NULL/)
      match(routine, /SIGNAL SQLSTATE '45000'/)
    }
  }
})

test('all primary keys are generated signed bigints and foreign keys target matching declared keys', () => {
  const mysql = renderDatabaseSchema('mysql')
  equal(mysql.split('`id` BIGINT NOT NULL AUTO_INCREMENT').length - 1, tables.length)
  for (const table of schemaTables) {
    deepStrictEqual(table.columns.find(c => c.name === 'id'),
      { name: 'id', type: 'bigint', nullable: false, identity: true }, table.name)
    for (const fk of table.constraints.filter(c => c.kind === 'foreign')) {
      const target = schemaTables.find(t => t.name === fk.references.table)
      equal(target.constraints.some(c => (c.kind === 'unique' || c.kind === 'primary')
        && c.columns.join(',') === fk.references.columns.join(',')), true, fk.name)
      const types = (t, fields) => fields.map(field => t.columns.find(c => c.name === field).type)
      deepStrictEqual(types(table, fk.columns), types(target, fk.references.columns), fk.name)
    }
  }
})

test('formerly standalone identifiers remain unique business keys', () => {
  const keys = { auth_sessions: 'session_id', messages: 'message_id', turns: 'turn_id', users: 'user_id' }
  for (const [name, key] of Object.entries(keys)) {
    const table = schemaTables.find(t => t.name === name)
    equal(table.columns.find(c => c.name === key).nullable, false, name)
    equal(table.constraints.some(c => c.kind === 'unique' && c.columns.length === 1 && c.columns[0] === key), true, name)
  }
})

test('user resource change tokens have one portable key per user and resource type', () => {
  const table = schemaTables.find(t => t.name === 'user_resource_changes')
  deepStrictEqual(table?.constraints.find(c => c.kind === 'unique')?.columns, ['user_id', 'resource_type'])
  const fk = table.constraints.find(c => c.kind === 'foreign')
  deepStrictEqual(fk.references, { table: 'users', columns: ['user_id'] })
  deepStrictEqual(fk.columns, ['owner_user_id'])
  equal(fk.onDelete, 'cascade')
  match(table.constraints.find(c => c.name === 'user_resource_changes_owner_check').expression, /'_system'/)
  for (const engine of ['postgres', 'mysql', 'sqlite']) {
    match(renderDatabaseSchema(engine), /user_resource_changes_user_type_key/)
  }
})
