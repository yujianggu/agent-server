import { deepStrictEqual, equal, rejects, throws } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { renderDatabaseSchema, schemaTables } from './index.mjs'

const auditFields = ['created_at', 'updated_at', 'created_by_user_id', 'updated_by_user_id']
const tables = schemaTables.map(({ name }) => name).sort()

const seed = `
INSERT INTO workspaces (workspace_id) VALUES ('first'), ('second');
INSERT INTO users (user_id) VALUES ('member');
INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('first', 'member');
INSERT INTO business_system_categories (workspace_id, category_id, name)
VALUES ('first', 'delivery', '交付'), ('second', 'delivery', '交付');
`

test('PostgreSQL schema creates 44 tables with a single id primary key and audit columns', async () => {
  equal(tables.length, 44)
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
    await rejects(db.exec("INSERT INTO business_system_categories (workspace_id, category_id, name) VALUES ('first', 'delivery', '重复')"), { code: '23505' })
    await rejects(db.exec("INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('missing', 'member')"), { code: '23503' })
  } finally {
    await db.close()
  }
})

test('SQLite creates the same 44 primary keys and enforces natural keys and foreign keys', () => {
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
  throws(() => execute("INSERT INTO business_system_categories (workspace_id, category_id, name) VALUES ('first', 'delivery', '重复');"), /UNIQUE constraint failed/)
  throws(() => execute("INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('missing', 'member');"), /FOREIGN KEY constraint failed/)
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
