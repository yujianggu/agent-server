import { deepStrictEqual, doesNotMatch, equal, match, rejects, throws } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { renderDatabaseSchema, schemaTables } from './index.mjs'

const table = name => schemaTables.find(model => model.name === name)
const field = (name, key) => table(name).columns.find(column => column.name === key)

test('skill and plugin releases share the market category directory', () => {
  const releases = table('managed_package_releases')
  const category = releases.constraints.find(key => key.kind === 'foreign' && key.columns.includes('category_id'))
  deepStrictEqual(category?.references, { table: 'market_categories', columns: ['category_id'] })
})

test('market sync stores version pins and metadata without repository file snapshots', () => {
  const installations = table('managed_package_installations')
  equal(table('repository_skill_snapshots'), undefined)
  const reference = installations.constraints.find(key => key.references?.table === 'market_items')
  deepStrictEqual(reference?.columns, ['package_kind', 'repository_item_id'])
  deepStrictEqual(reference?.references.columns, ['kind', 'id'])
  equal(reference?.onDelete, undefined)
  equal(table('market_sources').sqliteAutoincrement, true)
  equal(field('market_sources', 'skills_root').default, '')
  equal(field('market_items', 'sync_managed').default, false)
  for (const [name, fields] of [
    ['managed_package_installations', ['installation_metadata']],
    ['market_items', ['metadata_overrides']],
    ['market_source_sync_tasks', ['config_snapshot', 'plan']],
    ['market_source_sync_details', ['before_metadata', 'after_metadata']],
  ]) {
    for (const column of fields) deepStrictEqual(field(name, column), { name: column, type: 'json', nullable: true })
  }
  for (const engine of ['postgres', 'mysql', 'sqlite']) {
    const sql = renderDatabaseSchema(engine)
    doesNotMatch(sql, /repository_skill_snapshots/)
    for (const name of ['market_source_sync_tasks', 'market_source_sync_details', 'market_source_item_exclusions']) {
      match(sql, new RegExp(name))
    }
  }
  match(renderDatabaseSchema('mysql'), /GENERATED ALWAYS AS \(CASE WHEN `status` IN \('pending', 'running'\) THEN `source_id`/)
})

function fixture(engine) {
  const now = engine === 'sqlite' ? '0' : 'CURRENT_TIMESTAMP'
  const audit = 'created_at, updated_at, created_by_user_id, updated_by_user_id'
  const actor = `${now}, ${now}, 'operator', 'operator'`
  const task = `INSERT INTO market_source_sync_tasks (source_id, source_code, source_name, repo_url, repo_ref,
    internal_branch, trigger_type, operator_username, ${audit})
    SELECT id, source_code, name, repo_url, default_branch, 'market/shared', 'manual', 'operator.name', ${actor}
    FROM market_sources WHERE source_code = 'examples'`
  const exclusion = `INSERT INTO market_source_item_exclusions (source_id, skill_code, ${audit})
    SELECT id, 'reports', ${actor} FROM market_sources WHERE source_code = 'examples'`
  const setup = `INSERT INTO market_sources (source_code, kind, name, git_provider, repo_url, default_branch, ${audit})
    VALUES ('examples', 'skill', 'Examples', 'github', 'https://github.com/example/repo', 'main', ${actor});
    INSERT INTO market_items (source_code, kind, skill_code, title, summary, tags, sync_managed, version_number, ${audit})
    VALUES ('examples', 'skill', 'reports', 'Reports', 'Report summary', '${engine === 'sqlite' ? '[]' : '{}'}', true, 1, ${actor});
    ${task};
    INSERT INTO market_source_sync_details (task_id, market_item_id, action, status, after_metadata, ${audit})
    SELECT t.id, i.id, 'create', 'success', '{}', ${actor}
    FROM market_source_sync_tasks t JOIN market_items i ON t.source_code = i.source_code;
    ${exclusion};`
  const invalid = [
    [task, '23505', /UNIQUE constraint/],
    [exclusion, '23505', /UNIQUE constraint/],
    ["UPDATE market_source_sync_tasks SET trigger_type = 'bad'", '23514', /CHECK constraint/],
    ["UPDATE market_source_sync_tasks SET status = 'bad'", '23514', /CHECK constraint/],
    ["UPDATE market_source_sync_tasks SET phase = 'bad'", '23514', /CHECK constraint/],
    ['UPDATE market_source_sync_tasks SET skipped_count = -1', '23514', /CHECK constraint/],
    ["UPDATE market_source_sync_details SET action = 'delete'", '23514', /CHECK constraint/],
    ["UPDATE market_source_sync_details SET status = 'bad'", '23514', /CHECK constraint/],
    ['UPDATE market_source_sync_details SET task_id = 999', '23503', /FOREIGN KEY constraint/],
    ['UPDATE market_source_item_exclusions SET source_id = 999', '23503', /FOREIGN KEY constraint/],
    ['UPDATE market_items SET version_number = 0', '23514', /CHECK constraint/],
  ]
  const finish = `UPDATE market_source_sync_tasks SET status = 'partial_success', phase = 'finished';
    ${task};
    DELETE FROM market_items WHERE source_code = 'examples';
    DELETE FROM market_sources WHERE source_code = 'examples';`
  const query = `SELECT t.status, t.phase, t.total_count, t.skills_root,
    CAST(t.source_id AS TEXT) AS source_id, CAST(d.market_item_id AS TEXT) AS market_item_id,
    CAST((SELECT COUNT(*) FROM market_source_item_exclusions) AS INTEGER) AS exclusions
    FROM market_source_sync_tasks t LEFT JOIN market_source_sync_details d ON t.id = d.task_id ORDER BY t.id`
  return { setup, invalid, finish, query }
}

const expected = [
  { status: 'partial_success', phase: 'finished', total_count: 0, skills_root: '', source_id: '1', market_item_id: '1', exclusions: 0 },
  { status: 'pending', phase: 'preparing', total_count: 0, skills_root: '', source_id: '1', market_item_id: null, exclusions: 0 },
]

test('PostgreSQL protects active syncs and retains history after deleting items and sources', async () => {
  const db = new PGlite()
  try {
    const { setup, invalid, finish, query } = fixture('postgres')
    await db.exec(renderDatabaseSchema('postgres') + setup)
    for (const [sql, code] of invalid) await rejects(db.exec(sql), { code }, sql)
    await db.exec(finish)
    deepStrictEqual((await db.query(query)).rows, expected)
  } finally { await db.close() }
})

test('SQLite protects active syncs and retains history after deleting items and sources', () => {
  const { setup, invalid, finish, query } = fixture('sqlite')
  const schema = renderDatabaseSchema('sqlite')
  const run = sql => execFileSync('sqlite3', ['-json', ':memory:'], {
    input: '.bail on\n' + schema + setup + sql + ';', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  })
  for (const [sql, , error] of invalid) throws(() => run(sql), error, sql)
  deepStrictEqual(JSON.parse(run(finish + query)), expected)
})
