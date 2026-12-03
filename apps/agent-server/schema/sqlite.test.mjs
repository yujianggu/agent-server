import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { renderSqlite } from './sqlite.mjs'

const tables = [
  {
    name: 'experts',
    columns: [
      { name: 'id', type: 'integer', nullable: false },
      { name: 'version', type: 'integer', nullable: false },
      { name: 'code', type: 'text', nullable: false },
      { name: 'generated_role', type: 'text', nullable: true, generatedValue: 'user' },
      { name: 'created_at', type: 'instant', nullable: false, default: { now: true } },
    ],
    constraints: [
      { name: 'experts_pkey', kind: 'primary', columns: ['id'] },
      { name: 'experts_revision_fkey', kind: 'foreign', columns: ['id', 'version'],
        references: { table: 'revisions', columns: ['expert_id', 'version'] }, deferred: true },
      { name: 'experts_code_check', kind: 'check', expression: "char_length(code) >= 2 AND code REGEXP '^[a-z][a-z0-9]*([-_][a-z0-9]+)*$'" },
    ],
    indexes: [],
  },
  {
    name: 'revisions',
    columns: [
      { name: 'expert_id', type: 'integer', nullable: false },
      { name: 'version', type: 'integer', nullable: false },
      { name: 'active', type: 'boolean', nullable: false, default: false },
      { name: 'payload', type: 'json', nullable: true },
      { name: 'skills', type: 'text-list', nullable: false },
    ],
    constraints: [
      { name: 'revisions_pkey', kind: 'primary', columns: ['expert_id', 'version'] },
      { name: 'revisions_expert_fkey', kind: 'foreign', columns: ['expert_id'], references: { table: 'experts', columns: ['id'] }, onDelete: 'cascade' },
    ],
    indexes: [{ name: 'one_active_revision', unique: true, columns: ['expert_id'], where: 'active' }],
  },
  {
    name: 'events',
    columns: [
      { name: 'id', type: 'bigint', nullable: false, identity: true },
      { name: 'sequence', type: 'integer', nullable: false },
      { name: 'opaque', type: 'text', nullable: true, byteLimit: 4 },
    ],
    constraints: [
      { name: 'events_pkey', kind: 'primary', columns: ['id'] },
      { name: 'events_sequence_key', kind: 'unique', columns: ['sequence'] },
    ],
    indexes: [],
  },
]

const seed = `
  BEGIN;
  INSERT INTO experts (id, version, code) VALUES (1, 1, 'notes-1_review');
  INSERT INTO revisions (expert_id, version, active, skills) VALUES (1, 1, 1, '["summary"]');
  COMMIT;
`

function run(sql) {
  const result = spawnSync('sqlite3', ['-batch', '-bail', ':memory:'], {
    input: renderSqlite(tables) + '\n' + seed + '\n' + sql,
    encoding: 'utf8',
  })
  if (result.error) throw result.error
  return result
}

test('creates a SQLite schema with UTC milliseconds, generated values and deferred foreign keys', () => {
  const truth = run(`SELECT generated_role, typeof(created_at), created_at FROM experts; PRAGMA foreign_key_check;`)
  assert.equal(truth.status, 0, truth.stderr)
  const time = Number(truth.stdout.trim().split('|').at(2))
  assert.match(truth.stdout, /^user\|integer\|\d+\n$/)
  assert.ok(Math.abs(time - Date.now()) < 10_000)
})

test('generates the sole primary key for surrogate-key tables', () => {
  const rows = run('INSERT INTO events (sequence) VALUES (10), (20); SELECT id, sequence FROM events ORDER BY id;')
  assert.equal(rows.status, 0, rows.stderr)
  assert.equal(rows.stdout.trim(), '1|10\n2|20')

  const duplicate = run('INSERT INTO events (sequence) VALUES (10), (10);')
  assert.notEqual(duplicate.status, 0)
  assert.match(duplicate.stderr, /UNIQUE constraint failed: events.sequence/)
})

test('enforces UTF-8 byte limits on opaque keys', () => {
  const tooLong = run("INSERT INTO events (sequence, opaque) VALUES (10, '目录');")
  assert.notEqual(tooLong.status, 0)
  assert.match(tooLong.stderr, /CHECK constraint failed/)

  const fourBytes = run("INSERT INTO events (sequence, opaque) VALUES (10, 'éé');")
  assert.equal(fourBytes.status, 0, fourBytes.stderr)
})

test('enforces SQLite types, checks, partial uniqueness and foreign keys', () => {
  const statements = [
    ["INSERT INTO revisions VALUES (1, 2, 2, NULL, '[]');", /CHECK constraint failed/],
    ["INSERT INTO revisions VALUES (1, 2, 0, NULL, '{}');", /CHECK constraint failed/],
    ["INSERT INTO revisions VALUES (1, 2, 0, '_', '[]');", /CHECK constraint failed/],
    ["INSERT INTO revisions VALUES (1, 2, 1, NULL, '[]');", /UNIQUE constraint failed/],
    ["BEGIN; INSERT INTO experts (id, version, code) VALUES (2, 1, 'a-_z');", /CHECK constraint failed/],
    ["BEGIN; INSERT INTO experts (id, version, code) VALUES (2, 1, 'absent'); COMMIT;", /FOREIGN KEY constraint failed/],
  ]
  for (const [sql, error] of statements) {
    const result = run(sql)
    assert.notEqual(result.status, 0, sql)
    assert.match(result.stderr, error, sql)
  }
})
