import { deepStrictEqual, doesNotMatch, equal, match, rejects, throws } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { expertIdentitySchemaStatements, renderDatabaseSchema, schemaStatements, schemaStatementsV59,
  schemaTables, schemaTablesV61, schemaTablesV62, schemaTablesV63, schemaTablesV65, workspaceRecordIdentitySchemaStatements } from './index.mjs'

const auditFields = ['created_at', 'updated_at', 'created_by_user_id', 'updated_by_user_id']
const tables = schemaTables.map(({ name }) => name).sort()

test('work directories have independent record identities and common audit fields', () => {
  const table = schemaTables.find(table => table.name === 'server_work_directories')
  deepStrictEqual(table.columns.map(column => column.name), ['id', 'dir_type_code', 'directory_path', ...auditFields])
  equal(table.constraints.some(constraint => constraint.kind === 'unique'), false)
})

test('project relationships reference the single generated bigint project identity within their workspace', () => {
  const projects = schemaTables.find(table => table.name === 'projects')
  equal(projects.columns.some(column => column.name === 'project_id'), false)
  deepStrictEqual(projects.columns.find(column => column.name === 'id'),
    { name: 'id', type: 'bigint', nullable: false, identity: true })
  equal(projects.constraints.some(key => key.kind === 'unique' && key.columns.join() === 'workspace_id,id'), true)
  equal(tables.includes('project_memberships'), false)
  deepStrictEqual(projects.columns.find(column => column.name === 'owner_user_id'),
    { name: 'owner_user_id', type: 'text', nullable: false, limit: 128 })

  for (const name of ['conversations', 'project_catalog_items', 'project_library_files', 'project_pins', 'managed_skill_installations']) {
    const table = schemaTables.find(table => table.name === name)
    equal(table.columns.find(column => column.name === 'project_id').type, 'bigint', name)
    const reference = table.constraints.find(key => key.references?.table === 'projects')
    deepStrictEqual(reference.references.columns, name === 'project_pins'
      ? ['workspace_id', 'id', 'owner_user_id']
      : ['workspace_id', 'id'], name)
  }
  const conversations = schemaTables.find(table => table.name === 'conversations')
  equal(conversations.columns.find(column => column.name === 'removed_project_id').type, 'bigint')
})

test('conversation relationships use the generated bigint identity within their workspace', () => {
  const conversation = schemaTables.find(table => table.name === 'conversations')
  equal(conversation.columns.some(column => column.name === 'conversation_id'), false)
  equal(conversation.sqliteAutoincrement, true)
  equal(conversation.constraints.some(key => key.kind === 'unique' && key.columns.join() === 'workspace_id,id'), true)
  for (const table of schemaTables) {
    const reference = table.columns.find(column => column.name === 'conversation_id')
    if (reference) equal(reference.type, 'bigint', table.name)
    for (const key of table.constraints.filter(key => key.references?.table === 'conversations')) {
      deepStrictEqual(key.columns, ['workspace_id', 'conversation_id'], table.name)
      deepStrictEqual(key.references.columns, ['workspace_id', 'id'], table.name)
    }
  }
  const alias = schemaTables.find(table => table.name === 'conversation_legacy_ids')
  deepStrictEqual(alias.columns.find(column => column.name === 'legacy_conversation_id'),
    { name: 'legacy_conversation_id', type: 'text', nullable: false, limit: 36 })
  equal(alias.constraints.find(key => key.references?.table === 'conversations').onDelete, 'cascade')
  equal(schemaTablesV61.find(table => table.name === 'conversations').columns.find(column => column.name === 'conversation_id').type, 'uuid')
  equal(schemaTablesV61.some(table => table.name === 'conversation_legacy_ids'), false)
})

test('expert relationships reference the generated bigint identity within their workspace', () => {
  const experts = schemaTables.find(table => table.name === 'experts')
  equal(experts.columns.some(column => column.name === 'expert_id'), false)
  equal(experts.constraints.some(key => key.kind === 'unique' && key.columns.join() === 'workspace_id,id'), true)

  const expertReferences = ['expert_pins', 'expert_revisions', 'expert_shares', 'expert_market_listings',
    'expert_market_installs', 'expert_availability_events', 'turns', 'conversations']
  for (const name of expertReferences) {
    const column = name === 'conversations' ? 'default_expert_id' : 'expert_id'
    const table = schemaTables.find(table => table.name === name)
    equal(table.columns.find(field => field.name === column)?.type, 'bigint', name)
  }

  for (const table of schemaTables) {
    for (const key of table.constraints.filter(key => key.references?.table === 'experts')) {
      deepStrictEqual(key.columns, ['workspace_id', 'expert_id'], table.name)
      deepStrictEqual(key.references.columns, ['workspace_id', 'id'], table.name)
    }
  }

  const currentRevision = experts.constraints.find(key => key.references?.table === 'expert_revisions')
  deepStrictEqual(currentRevision.columns, ['workspace_id', 'id', 'version'])
  deepStrictEqual(currentRevision.references.columns, ['workspace_id', 'expert_id', 'version'])
  equal(currentRevision.deferred, true)
  equal(tables.includes('expert_legacy_ids'), false)
})

test('expert schema keeps v62 UUID fixtures and emits portable UTC timestamps for v63 expert tables', () => {
  const legacyExpert = schemaTablesV62.find(table => table.name === 'experts')
  equal(legacyExpert.columns.find(column => column.name === 'expert_id').type, 'uuid')
  const legacyTurn = schemaTablesV62.find(table => table.name === 'turns')
  equal(legacyTurn.columns.find(column => column.name === 'expert_id').type, 'text')

  const postgres = expertIdentitySchemaStatements('postgres').join('\n')
  doesNotMatch(postgres, /TIMESTAMPTZ/)
  match(postgres, /"removed_at" TIMESTAMP\(3\)/)
  const mysqlExperts = expertIdentitySchemaStatements('mysql').find(sql => sql.includes('CREATE TABLE `experts`'))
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
    equal(resource.constraints.some(key => key.kind === 'unique' && key.columns.join() === 'workspace_id,id'), true, name)
    const previous = schemaTablesV63.find(table => table.name === name)
    equal(previous.columns.find(column => column.name === legacyColumn).type, 'uuid', name)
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
  equal(alias.constraints.some(key => key.kind === 'unique' && key.columns.join() === 'workspace_id,resource_type,legacy_id'), true)
  equal(schemaTablesV63.some(table => table.name === 'library_legacy_ids'), false)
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
  deepStrictEqual(report.constraints.find(key => key.references?.table === folder.name).references.columns, ['workspace_id', 'id'])
  deepStrictEqual(pins.constraints.find(key => key.references?.table === report.name).references.columns, ['workspace_id', 'id'])

  const alias = schemaTables.find(table => table.name === 'business_dashboard_legacy_ids')
  deepStrictEqual(alias.columns.find(column => column.name === 'legacy_id'),
    { name: 'legacy_id', type: 'text', nullable: false, limit: 36 })
  deepStrictEqual(alias.constraints.filter(key => key.kind === 'foreign').map(key => [key.references.table, key.onDelete]),
    [[folder.name, 'cascade'], [report.name, 'cascade']])
})

test('scheduled tasks and Git operations use their generated primary keys', () => {
  const task = schemaTables.find(table => table.name === 'scheduled_tasks')
  const runs = schemaTables.find(table => table.name === 'scheduled_task_runs')
  const operations = schemaTables.find(table => table.name === 'skill_install_git_operations')
  equal(task.columns.some(column => column.name === 'task_id'), false)
  equal(task.sqliteAutoincrement, true)
  equal(runs.columns.find(column => column.name === 'task_id').type, 'bigint')
  deepStrictEqual(runs.constraints.find(key => key.references?.table === task.name).references.columns,
    ['id', 'workspace_id', 'conversation_id'])
  equal(operations.columns.some(column => column.name === 'operation_id'), false)
  equal(operations.sqliteAutoincrement, true)

  const alias = schemaTables.find(table => table.name === 'scheduled_task_legacy_ids')
  deepStrictEqual(alias.columns.find(column => column.name === 'legacy_task_id'),
    { name: 'legacy_task_id', type: 'text', nullable: false, limit: 36 })
  const reference = alias.constraints.find(key => key.references?.table === task.name)
  deepStrictEqual(reference.references.columns, ['workspace_id', 'id'])
  equal(reference.onDelete, 'cascade')
})

test('v65 workspace records store UTC milliseconds in portable PostgreSQL timestamps', () => {
  const ddl = workspaceRecordIdentitySchemaStatements('postgres').join('\n')
  doesNotMatch(ddl, /TIMESTAMPTZ|WITH TIME ZONE/i)
  for (const column of ['created_at', 'updated_at', 'started_at', 'start_at', 'next_run_at', 'next_attempt_at']) {
    match(ddl, new RegExp(`"${column}" TIMESTAMP\\(3\\)`))
  }
})

test('v66 identifies work items, expert folders and market items by their generated bigint keys', () => {
  const model = name => schemaTables.find(table => table.name === name)
  for (const [name, removed, aliases] of [
    ['home_work_items', 'work_item_id', 'home_work_item_legacy_ids'],
    ['expert_folders', 'folder_id', 'expert_folder_legacy_ids'],
    ['market_items', 'item_id', 'market_item_legacy_ids'],
  ]) {
    equal(model(name).columns.some(column => column.name === removed), false)
    equal(model(name).sqliteAutoincrement, true)
    equal(schemaTablesV65.find(table => table.name === name).columns.find(column => column.name === removed).type, 'uuid')
    const mapping = model(aliases).constraints.find(key => key.references?.table === name)
    equal(mapping.references.columns.at(-1), 'id')
    equal(mapping.onDelete, 'cascade')
  }
  for (const [name, column] of [['experts', 'folder_id'], ['repository_skill_snapshots', 'item_id'],
    ['managed_skill_installations', 'repository_item_id']]) {
    equal(model(name).columns.find(field => field.name === column).type, 'bigint')
  }
  const changed = new Set(['home_work_items', 'home_work_item_legacy_ids', 'expert_folders', 'expert_folder_legacy_ids',
    'experts', 'market_items', 'market_item_legacy_ids', 'repository_skill_snapshots', 'managed_skill_installations'])
  doesNotMatch(workspaceRecordIdentitySchemaStatements('postgres', schemaTables.filter(table => changed.has(table.name))).join('\n'),
    /TIMESTAMPTZ|WITH TIME ZONE/i)
})

const seed = `
INSERT INTO workspaces (workspace_id) VALUES ('first'), ('second');
INSERT INTO users (user_id, display_name) VALUES ('member', '市场成员');
INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('first', 'member');
INSERT INTO business_system_categories (workspace_id, category_id, name)
VALUES ('first', 'delivery', '交付'), ('second', 'delivery', '交付');
`

test('PostgreSQL schema creates 79 tables with a single id primary key and audit columns', async () => {
  equal(tables.length, 79)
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
    await rejects(db.exec("INSERT INTO business_system_categories (workspace_id, category_id, name) VALUES ('first', 'delivery', '重复')"), { code: '23505' })
    await rejects(db.exec("INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('missing', 'member')"), { code: '23503' })
  } finally {
    await db.close()
  }
})

test('SQLite creates the same 79 primary keys and enforces natural keys and foreign keys', () => {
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
  throws(() => execute("INSERT INTO business_system_categories (workspace_id, category_id, name) VALUES ('first', 'delivery', '重复');"), /UNIQUE constraint failed/)
  throws(() => execute("INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('missing', 'member');"), /FOREIGN KEY constraint failed/)
})

const projectFixtures = `
INSERT INTO users (user_id, display_name) VALUES ('first-only', '项目成员');
INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('first', 'first-only'), ('second', 'member');
INSERT INTO projects (workspace_id, name, owner_user_id, personal_owner_id) VALUES
  ('first', '个人聊天', 'member', 'member'), ('second', '个人聊天', 'member', 'member'),
  ('first', '项目一', 'member', NULL), ('first', '项目二', 'member', NULL);
INSERT INTO conversations (workspace_id, owner_id, project_id, title, provider_id)
VALUES ('first', 'member',
  (SELECT id FROM projects WHERE workspace_id = 'first' AND personal_owner_id = 'member'), '聊天', 'codex');
INSERT INTO conversation_legacy_ids (workspace_id, legacy_conversation_id, conversation_id)
SELECT workspace_id, '67ed9277-2742-473f-b0c8-c4f8b324019c', id FROM conversations;
`

const libraryFixtures = `
INSERT INTO library_sources (id, workspace_id, kind) VALUES (21, 'first', 'model'), (22, 'first', 'bos'), (23, 'second', 'model');
INSERT INTO library_spaces (id, workspace_id, source_id, name, name_key) VALUES (31, 'first', 21, 'Model', 'model');
INSERT INTO library_items (id, workspace_id, source_id, name, item_type) VALUES
  (41, 'first', 21, 'Doc', 'text'), (42, 'first', 22, 'BOS doc', 'text'), (43, 'second', 23, 'Other doc', 'text');
INSERT INTO library_item_versions (id, workspace_id, item_id, revision, name, can_read)
VALUES (51, 'first', 41, 'hash1', 'Doc', TRUE), (52, 'first', 42, 'hash2', 'BOS doc', TRUE), (53, 'second', 43, 'hash3', 'Other doc', TRUE);
UPDATE library_items SET version_id = 51 WHERE id = 41;
INSERT INTO library_space_items (workspace_id, source_id, space_id, item_id) VALUES ('first', 21, 31, 41);
INSERT INTO messages (workspace_id, conversation_id, message_id, message_seq, role, body)
SELECT workspace_id, id, '6cce8105-3c78-427b-99df-6bfaaa1d7977', 1, 'user', 'library message' FROM conversations;
INSERT INTO message_files (workspace_id, conversation_id, message_id, position, kind, file_id, library_version_id)
SELECT workspace_id, conversation_id, message_id, 0, 'library-version', NULL, 51 FROM messages;
INSERT INTO message_files (workspace_id, conversation_id, message_id, position, kind, file_id, library_version_id)
SELECT workspace_id, conversation_id, message_id, 1, 'library', 'f04eba29-d455-44d5-9a34-1d39856a9aa0', NULL FROM messages;
`

const libraryConstraints = [
  ['UPDATE library_items SET version_id = 52 WHERE id = 41', '23503', /FOREIGN KEY constraint failed/],
  ['UPDATE library_space_items SET item_id = 42', '23503', /FOREIGN KEY constraint failed/],
  ["UPDATE message_files SET library_version_id = 53 WHERE kind = 'library-version'", '23503', /FOREIGN KEY constraint failed/],
  ["UPDATE message_files SET file_id = 'f04eba29-d455-44d5-9a34-1d39856a9aa0' WHERE kind = 'library-version'",
    '23514', /CHECK constraint failed/],
  ["UPDATE message_files SET file_id = NULL WHERE kind = 'library'", '23514', /CHECK constraint failed/],
]

test('numeric library references keep workspace, source and version ownership checks', async () => {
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
  ["UPDATE conversations SET project_id = (SELECT id FROM projects WHERE workspace_id = 'second' AND personal_owner_id = 'member')",
    '23503', /FOREIGN KEY constraint failed/],
  ["INSERT INTO projects (workspace_id, name, owner_user_id, personal_owner_id) VALUES ('first', '个人聊天', 'member', 'member')",
    '23505', /UNIQUE constraint failed/],
  ["INSERT INTO projects (workspace_id, name, owner_user_id) VALUES ('second', '项目三', 'first-only')",
    '23503', /FOREIGN KEY constraint failed/],
  ["UPDATE projects SET personal_owner_id = 'first-only' WHERE name = '项目一'", '23514', /CHECK constraint failed/],
  ["INSERT INTO project_pins (workspace_id, project_id, user_id) SELECT workspace_id, id, 'first-only' FROM projects WHERE name = '项目一'",
    '23503', /FOREIGN KEY constraint failed/],
  ["UPDATE projects SET removed_at = created_at WHERE workspace_id = 'first' AND personal_owner_id = 'member'", '23514', /CHECK constraint failed/],
  [`INSERT INTO conversation_legacy_ids (workspace_id, legacy_conversation_id, conversation_id)
    SELECT 'second', '67ed9277-2742-473f-b0c8-c4f8b324019d', id FROM conversations`, '23503', /FOREIGN KEY constraint failed/],
]

test('PostgreSQL enforces conversation project ownership and one personal project per workspace member', async () => {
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
  match(mysql, /FOREIGN KEY \(`workspace_id`, `project_id`\) REFERENCES `projects` \(`workspace_id`, `id`\)/)
  match(mysql, /UNIQUE \(`workspace_id`, `personal_owner_id`\)/)
  match(mysql, /FOREIGN KEY \(`workspace_id`, `personal_owner_id`\) REFERENCES `workspace_memberships` \(`workspace_id`, `user_id`\)/)
  match(mysql, /FOREIGN KEY \(`workspace_id`, `project_id`, `user_id`\) REFERENCES `projects` \(`workspace_id`, `id`, `owner_user_id`\)/)
})

test('SQLite deletes a conversation alias and allocates a different ID for the next conversation', () => {
  const output = execFileSync('sqlite3', ['-json', ':memory:'], {
    input: `.bail on\n${renderDatabaseSchema('sqlite')}${seed}${projectFixtures}
      DELETE FROM conversations;
      INSERT INTO conversations (workspace_id, owner_id, project_id, title, provider_id)
      SELECT 'first', 'member', id, '新聊天', 'codex' FROM projects
      WHERE workspace_id = 'first' AND personal_owner_id = 'member';
      SELECT id, (SELECT count(*) FROM conversation_legacy_ids) AS aliases FROM conversations;`,
    encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  })
  deepStrictEqual(JSON.parse(output), [{ id: 2, aliases: 0 }])
})

test('v59 schema fixtures retain text project identifiers and their original foreign keys', () => {
  const mysql = schemaStatementsV59('mysql').join('\n')
  match(mysql, /`project_id` VARCHAR\(128\) NOT NULL/)
  match(mysql, /FOREIGN KEY \(`workspace_id`, `project_id`\) REFERENCES `projects` \(`workspace_id`, `project_id`\)/)
})

function marketFixtures(engine) {
  const time = engine === 'postgres' ? "'2026-12-07T00:00:00Z'" : '1796601600000'
  const tags = engine === 'postgres' ? "'{}'" : "'[]'"
  return `INSERT INTO market_sources (workspace_id, source_code, kind, name, name_key, git_provider, repo_url, default_branch,
      created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ('first', 'supply-quality', 'skill', '供应质量', '供应质量', 'gitlab', 'https://git.example/market/catalog', 'main',
      ${time}, ${time}, 'system', 'system');
    INSERT INTO market_items (workspace_id, source_code, kind, title, summary, tags, repo_path,
      created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ('first', 'supply-quality', 'skill', '检验', '检验指南', ${tags}, 'skills/Check',
      ${time}, ${time}, 'system', 'system'),
      ('first', 'supply-quality', 'skill', '检验', '检验指南', ${tags}, 'skills/check',
      ${time}, ${time}, 'system', 'system');`
}

const marketConstraintCases = [
  ["UPDATE market_items SET repo_path = 'skills/Check' WHERE repo_path = 'skills/check'", '23505', /UNIQUE constraint failed/],
  ["UPDATE market_items SET workspace_id = 'second'", '23503', /FOREIGN KEY constraint failed/],
  ["DELETE FROM market_sources WHERE source_code = 'supply-quality'", '23503', /FOREIGN KEY constraint failed/],
  ["INSERT INTO market_sources (workspace_id, source_code, name, name_key, git_provider, repo_url, default_branch, created_at, updated_at, created_by_user_id, updated_by_user_id) SELECT 'second', source_code, name, name_key, git_provider, repo_url, default_branch, created_at, updated_at, created_by_user_id, updated_by_user_id FROM market_sources", '23505', /UNIQUE constraint failed/],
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

test('PostgreSQL enforces global source codes, workspace ownership and repository path and state constraints', async () => {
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
  for (const [sql, , pattern] of marketConstraintCases) throws(() => execute(sql), pattern, sql)
  match(renderDatabaseSchema('mysql'), /`repo_path` VARBINARY\(1024\) DEFAULT ''/)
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
    const operations = engine === 'mysql' ? ['insert', 'update'] : []
    equal(routines.length, operations.length, engine)
    for (const [index, operation] of operations.entries()) {
      const routine = routines[index]
      match(routine, new RegExp('CREATE TRIGGER `skill_install_scope_check_' + operation + '` BEFORE ' + operation.toUpperCase() + ' ON `managed_skill_installations`'))
      match(routine, /NEW\.`scope_type` = 'user' AND NEW\.`user_id` IS NOT NULL AND NEW\.`project_id` IS NULL/)
      match(routine, /NEW\.`scope_type` = 'project' AND NEW\.`user_id` IS NULL AND NEW\.`project_id` IS NOT NULL/)
      match(routine, /NEW\.`scope_type` = 'system' AND NEW\.`workspace_id` IS NULL AND NEW\.`user_id` IS NULL AND NEW\.`project_id` IS NULL/)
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
      const usesTypePrimaryKey = table.name === 'data_dictionary_values' && fk.name === 'data_dictionary_values_type_fkey'
      equal(target.constraints.some(c => (c.kind === 'unique' || (usesTypePrimaryKey && c.kind === 'primary'))
        && c.columns.join(',') === fk.references.columns.join(',')), true, fk.name)
      const types = (t, fields) => fields.map(field => t.columns.find(c => c.name === field).type)
      deepStrictEqual(types(table, fk.columns), types(target, fk.references.columns), fk.name)
    }
  }
})

test('formerly standalone identifiers remain unique business keys', () => {
  const keys = { auth_sessions: 'session_id', messages: 'message_id',
    turns: 'turn_id', users: 'user_id', workspaces: 'workspace_id' }
  for (const [name, key] of Object.entries(keys)) {
    const table = schemaTables.find(t => t.name === name)
    equal(table.columns.find(c => c.name === key).nullable, false, name)
    equal(table.constraints.some(c => c.kind === 'unique' && c.columns.length === 1 && c.columns[0] === key), true, name)
  }
})
