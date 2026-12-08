import { deepStrictEqual, equal, match, rejects, throws } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { renderDatabaseSchema, schemaTables } from './index.mjs'

const auditFields = ['created_at', 'updated_at', 'created_by_user_id', 'updated_by_user_id']
const tables = schemaTables.map(({ name }) => name).sort()

const seed = `
INSERT INTO workspaces (workspace_id) VALUES ('first'), ('second');
INSERT INTO users (user_id, display_name) VALUES ('member', '市场成员');
INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('first', 'member');
INSERT INTO business_system_categories (workspace_id, category_id, name)
VALUES ('first', 'delivery', '交付'), ('second', 'delivery', '交付');
`

test('PostgreSQL schema creates 67 tables with a single id primary key and audit columns', async () => {
  equal(tables.length, 67)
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

test('SQLite creates the same 67 primary keys and enforces natural keys and foreign keys', () => {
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
INSERT INTO projects (workspace_id, project_id, name, personal_owner_id) VALUES
  ('first', 'personal-first', '个人聊天', 'member'), ('second', 'personal-second', '个人聊天', 'member'),
  ('first', 'team-first', '项目一', NULL), ('first', 'team-second', '项目二', NULL);
INSERT INTO conversations (conversation_id, workspace_id, owner_id, project_id, title, provider_id)
VALUES ('67ed9277-2742-473f-b0c8-c4f8b324019c', 'first', 'member', 'personal-first', '聊天', 'codex');
`

const projectConstraints = [
  ['UPDATE conversations SET project_id = NULL', '23502', /NOT NULL constraint failed/],
  ["UPDATE conversations SET project_id = 'personal-second'", '23503', /FOREIGN KEY constraint failed/],
  ["INSERT INTO projects (workspace_id, project_id, name, personal_owner_id) VALUES ('first', 'duplicate', '个人聊天', 'member')",
    '23505', /UNIQUE constraint failed/],
  ["INSERT INTO projects (workspace_id, project_id, name, personal_owner_id) VALUES ('second', 'wrong-owner', '个人聊天', 'first-only')",
    '23503', /FOREIGN KEY constraint failed/],
  ["UPDATE projects SET removed_at = created_at WHERE project_id = 'personal-first'", '23514', /CHECK constraint failed/],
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
  match(conversations, /`project_id` VARCHAR\(128\) NOT NULL/)
  match(mysql, /UNIQUE \(`workspace_id`, `personal_owner_id`\)/)
  match(mysql, /FOREIGN KEY \(`workspace_id`, `personal_owner_id`\) REFERENCES `workspace_memberships` \(`workspace_id`, `user_id`\)/)
})

const firstMarketItem = '1a529d00-0000-4000-8000-000000000001'
const secondMarketItem = '1a529d00-0000-4000-8000-000000000002'

function marketFixtures(engine) {
  const time = engine === 'postgres' ? "'2026-12-07T00:00:00Z'" : '1796601600000'
  const tags = engine === 'postgres' ? "'{}'" : "'[]'"
  return `INSERT INTO market_sources (workspace_id, source_code, kind, name, name_key, git_provider, repo_url, default_branch,
      created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ('first', 'supply-quality', 'skill', '供应质量', '供应质量', 'gitlab', 'https://git.example/market/catalog', 'main',
      ${time}, ${time}, 'system', 'system');
    INSERT INTO market_items (workspace_id, item_id, source_code, kind, title, summary, tags, repo_path,
      created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ('first', '${firstMarketItem}', 'supply-quality', 'skill', '检验', '检验指南', ${tags}, 'skills/Check',
      ${time}, ${time}, 'system', 'system'),
      ('first', '${secondMarketItem}', 'supply-quality', 'skill', '检验', '检验指南', ${tags}, 'skills/check',
      ${time}, ${time}, 'system', 'system');`
}

const marketConstraintCases = [
  ["UPDATE market_items SET repo_path = 'skills/Check' WHERE item_id = '" + secondMarketItem + "'", '23505', /UNIQUE constraint failed/],
  ["UPDATE market_items SET workspace_id = 'second'", '23503', /FOREIGN KEY constraint failed/],
  ["DELETE FROM market_sources WHERE source_code = 'supply-quality'", '23503', /FOREIGN KEY constraint failed/],
  ["INSERT INTO market_sources (workspace_id, source_code, name, name_key, git_provider, repo_url, default_branch, created_at, updated_at, created_by_user_id, updated_by_user_id) SELECT 'second', source_code, name, name_key, git_provider, repo_url, default_branch, created_at, updated_at, created_by_user_id, updated_by_user_id FROM market_sources", '23505', /UNIQUE constraint failed/],
  ["UPDATE market_sources SET git_provider = 'bitbucket'", '23514', /CHECK constraint failed/],
  ["UPDATE market_sources SET source_code = 'UPPER'", '23514', /CHECK constraint failed/],
  ["UPDATE market_sources SET kind = 'other'", '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET kind = 'book'", '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET status = 'published'", '23514', /CHECK constraint failed/],
  ["UPDATE market_items SET published_at = created_at", '23514', /CHECK constraint failed/],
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
  match(renderDatabaseSchema('mysql'), /`repo_path` VARBINARY\(1024\) NOT NULL/)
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
    const sql = renderDatabaseSchema(engine)
    equal(/\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?(?:TRIGGER|FUNCTION)\b/i.test(sql), false, engine)
  }
})

test('all primary keys are generated signed bigints and foreign keys target matching business keys', () => {
  const mysql = renderDatabaseSchema('mysql')
  equal(mysql.split('`id` BIGINT NOT NULL AUTO_INCREMENT').length - 1, tables.length)
  for (const table of schemaTables) {
    deepStrictEqual(table.columns.find(c => c.name === 'id'),
      { name: 'id', type: 'bigint', nullable: false, identity: true }, table.name)
    for (const fk of table.constraints.filter(c => c.kind === 'foreign')) {
      const target = schemaTables.find(t => t.name === fk.references.table)
      equal(target.constraints.some(c => c.kind === 'unique'
        && c.columns.join(',') === fk.references.columns.join(',')), true, fk.name)
      const types = (t, fields) => fields.map(field => t.columns.find(c => c.name === field).type)
      deepStrictEqual(types(table, fk.columns), types(target, fk.references.columns), fk.name)
    }
  }
})

test('formerly standalone identifiers remain unique business keys', () => {
  const keys = { auth_sessions: 'session_id', conversations: 'conversation_id', messages: 'message_id',
    scheduled_tasks: 'task_id', turns: 'turn_id', users: 'user_id', workspaces: 'workspace_id' }
  for (const [name, key] of Object.entries(keys)) {
    const table = schemaTables.find(t => t.name === name)
    equal(table.columns.find(c => c.name === key).nullable, false, name)
    equal(table.constraints.some(c => c.kind === 'unique' && c.columns.length === 1 && c.columns[0] === key), true, name)
  }
})
