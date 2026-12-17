import { deepStrictEqual, equal, match, rejects, throws } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { renderDatabaseSchema, schemaTables } from './index.mjs'

const table = 'market_publication_operations'
const key = 'a'.repeat(64)
const commit = 'b'.repeat(40)

test('publication operations have portable identity, active slot and recovery indexes', () => {
  const model = schemaTables.find(item => item.name === table)
  equal(model?.sqliteAutoincrement, true)
  deepStrictEqual(model.constraints.filter(c => c.kind === 'unique').map(c => c.columns),
    [['resource_type', 'resource_id', 'request_id'], ['active_key']])
  deepStrictEqual(model.indexes.map(index => index.columns),
    [['status', 'next_attempt_at', 'id'], ['status', 'lease_until', 'id']])
  const mysql = renderDatabaseSchema('mysql')
  match(mysql, /CREATE TABLE `market_publication_operations`/)
  match(mysql, /UNIQUE \(`resource_type`, `resource_id`, `request_id`\)/)
  match(mysql, /UNIQUE \(`active_key`\)/)
  match(mysql, /`active_key` VARCHAR\(64\),/)
  match(mysql, /`lease_until` DATETIME\(3\),/)
  match(mysql, /CREATE INDEX `market_publication_due` ON `market_publication_operations` \(`status`, `next_attempt_at`, `id`\)/)
})

function fixture(engine) {
  const now = engine === 'sqlite' ? '0' : 'CURRENT_TIMESTAMP'
  const insert = (kind, request, active) => `INSERT INTO ${table}
    (resource_type, resource_id, resource_code, owner_user_id, request_id, source_code, version_number,
     category_id, draft_commit, target_path, active_key, next_attempt_at, payload,
     created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ('${kind}', 9007199254740993, 'notes', 'member', '${request}', 'official', 1,
      'review', '${commit}', '${kind}s/notes', '${active}', ${now}, '{}', ${now}, ${now}, 'member', 'member')`
  const setup = insert('skill', 'req', key) + ';' + insert('plugin', 'req', 'c'.repeat(64)) + ';'
  const invalid = [
    [insert('skill', 'req', 'd'.repeat(64)), '23505', /UNIQUE constraint/],
    [insert('skill', 'next', key), '23505', /UNIQUE constraint/],
    ...["status = 'unknown'", "resource_type = 'expert'", 'attempt_count = -1', 'version_number = 0',
      "target_path = '" + 'p'.repeat(513) + "'"].map(change =>
      [`UPDATE ${table} SET ${change} WHERE resource_type = 'skill'`, '23514', /CHECK constraint/]),
    [`UPDATE ${table} SET payload = NULL`, '23502', /NOT NULL constraint/],
  ]
  const finish = `UPDATE ${table} SET status = 'running', lease_token = 'lease', lease_until = ${now};
    UPDATE ${table} SET status = 'git_completed', market_commit = '${commit}';
    UPDATE ${table} SET status = 'completed', active_key = NULL, lease_token = NULL, lease_until = NULL;
    ${insert('skill', 'next', key)};`
  const query = `SELECT resource_type, request_id, status, attempt_count FROM ${table} ORDER BY id`
  return { setup, invalid, finish, query }
}

const expected = [
  { resource_type: 'skill', request_id: 'req', status: 'completed', attempt_count: 0 },
  { resource_type: 'plugin', request_id: 'req', status: 'completed', attempt_count: 0 },
  { resource_type: 'skill', request_id: 'next', status: 'pending', attempt_count: 0 },
]

test('PostgreSQL separates skill and plugin request IDs and releases completed publication slots', async () => {
  const db = new PGlite()
  try {
    const { setup, invalid, finish, query } = fixture('postgres')
    await db.exec(renderDatabaseSchema('postgres') + setup)
    for (const [sql, code] of invalid) await rejects(db.exec(sql), { code }, sql)
    await db.exec(finish)
    deepStrictEqual((await db.query(query)).rows, expected)
  } finally { await db.close() }
})

test('SQLite separates skill and plugin request IDs and releases completed publication slots', () => {
  const { setup, invalid, finish, query } = fixture('sqlite')
  const schema = renderDatabaseSchema('sqlite')
  const run = sql => execFileSync('sqlite3', ['-json', ':memory:'], {
    input: '.bail on\n' + schema + setup + sql + ';', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  })
  for (const [sql, , error] of invalid) throws(() => run(sql), error, sql)
  deepStrictEqual(JSON.parse(run(finish + query)), expected)
})
