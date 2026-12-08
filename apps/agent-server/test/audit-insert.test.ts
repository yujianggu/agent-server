import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { withAuditUser } from '../src/audit-actor.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { expect, test } from 'vitest'
import { auditInsert } from '../src/adapters/persistence/audit-insert.js'

const context = { table: 'users', engine: 'postgres', actor: '$5', now: '$6' } as const

test('stamps each VALUES tuple and preserves the conflict and returning clauses', () => {
  const tail = 'ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name RETURNING *'
  const sql = auditInsert(`INSERT INTO users(user_id, display_name)
    VALUES ($1, ')),''(,'), ($2, coalesce($3, $4)) ${tail}`, context)
  expect(sql).toContain("($1, ')),''(,', $6, $6, $5, $5)")
  expect(sql).toContain('($2, coalesce($3, $4), $6, $6, $5, $5)')
  expect(sql.endsWith(tail)).toBe(true)
})

test('stamps INSERT SELECT projections while keeping all FROM, JOIN and WHERE constraints', () => {
  const source = 'FROM users u WHERE EXISTS (SELECT 1 FROM workspace_memberships WHERE user_id = u.user_id)'
  const sql = auditInsert(`INSERT INTO users (user_id, display_name)
    SELECT $1, coalesce((SELECT 'FROM, WHERE'), u.display_name) ${source}`, context)
  expect(sql).toContain("SELECT $1, coalesce((SELECT 'FROM, WHERE'), u.display_name), $6, $6, $5, $5")
  expect(sql.endsWith(source)).toBe(true)
})

test('replaces supplied audit identities and modification times, preserving explicit creation times', () => {
  const sql = auditInsert(`INSERT INTO users ("created_by_user_id", user_id, updated_by_user_id, updated_at, created_at)
    VALUES ($1, $2, 'spoof', $3, $4), ('fake', $2, 'spoof', $3, DEFAULT)`, context)
  expect(sql).toContain('(user_id, created_at, updated_at, created_by_user_id, updated_by_user_id)')
  expect(sql).not.toMatch(/\$1|\$3|spoof|fake/)
  expect(sql).toContain('($2, COALESCE($4, $6), COALESCE($4, $6), $5, $5)')
  expect(sql).toContain('($2, $6, $6, $5, $5)')
})

test.each([
  'INSERT INTO users VALUES ($1)',
  'INSERT INTO users (user_id) VALUES ($1), ($2, $3)',
  'INSERT INTO users (user_id, user_id) VALUES ($1, $2)',
  'INSERT INTO users (user_id) SELECT $1 UNION ALL SELECT $2',
  'INSERT INTO users (user_id) VALUES ()',
  'INSERT INTO users (user_id) SELECT * FROM source',
  'INSERT INTO users (user_id) TABLE source',
  'INSERT INTO users (user_id) VALUES ($1) ON DUPLICATE KEY UPDATE user_id=$2',
  'INSERT INTO users (user_id) SELECT user_id FROM users ON DUPLICATE KEY UPDATE user_id=$1',
])('rejects unsupported INSERT syntax rather than leaving a write unaudited', sql => {
  expect(() => auditInsert(sql, context)).toThrow()
})

const engines = [
  { name: 'PGlite', databaseUrl: undefined },
  ...(isBuiltin('node:sqlite') ? [{ name: 'SQLite', databaseUrl: 'sqlite::memory:' }] : []),
  ...(process.env.TEST_DATABASE_URL ? [{ name: 'external', databaseUrl: process.env.TEST_DATABASE_URL }] : []),
]

test.for(engines)('audits batch and conditional inserts ($name)', async (options, t) => {
  const db = await openDatabase(options)
  t.onTestFinished(() => db.close())
  const actor = randomUUID()
  const ids = Array.from({ length: 3 }, () => randomUUID())
  const created = new Date('2026-01-02T03:04:05.006Z')
  await withAuditUser(actor, () => db.transaction(async tx => {
    await tx.run(`INSERT INTO users (user_id, display_name, created_at, created_by_user_id)
      VALUES ($1, $1, $3, $5), ($2, $2, $4, $5)`, [ids[0], ids[1], created, null, 'spoof'])
    const sql = 'INSERT INTO users (user_id, display_name) SELECT $1, $1 FROM users WHERE user_id = $2'
    expect(await tx.run(sql, [ids[2], randomUUID()])).toBe(0)
    expect(await tx.run(sql, [ids[2], ids[0]])).toBe(1)
    const rows = await tx.rows('SELECT * FROM users WHERE user_id IN ($1, $2, $3)', ids)
    expect(rows).toHaveLength(3)
    for (const row of rows) {
      expect(row.created_at).toBeInstanceOf(Date)
      expect(row.updated_at).toEqual(row.created_at)
      expect(row.created_by_user_id).toBe(actor)
      expect(row.updated_by_user_id).toBe(actor)
    }
    expect(rows.find(row => row.user_id === ids[0])?.created_at).toEqual(created)
  }))
})
