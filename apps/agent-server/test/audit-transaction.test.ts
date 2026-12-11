import { expect, test } from 'vitest'
import { prepareAudit } from '../src/adapters/persistence/audit-transaction.js'

test('only binds the trusted actor and compacts removed parameters without changing literals', () => {
  const actor = "alice'); --"
  const { sql, values } = prepareAudit('postgres', actor,
    "INSERT INTO users(user_id, created_by_user_id, display_name) VALUES ($1, $2, 'literal ($2);');", ['a', 'forged'])
  expect(sql).toContain("'literal ($2);'")
  expect(sql).not.toContain(actor)
  expect(values).toEqual(['a', actor])
})

test('rejects writes that could bypass audit or bind missing parameters to the actor', () => {
  for (const sql of ['UPDATE users SET display_name = $1', 'UPDATE missing SET x=1',
    "SELECT 1; UPDATE users SET display_name = 'x'", 'WITH x AS (SELECT 1) UPDATE users SET active=true',
    'INSERT INTO users(user_id) VALUES (1) ON DUPLICATE KEY UPDATE active=true',
    'UPDATE users, local_credentials SET active=true', 'REPLACE INTO users(user_id) VALUES (1)', 'UPDATE users SET active=(true']) {
    expect(() => prepareAudit('mysql', 'alice', sql, [])).toThrow()
  }
})

test('rejects replacing a generated primary key in direct and conflict updates', () => {
  for (const sql of [
    'UPDATE users SET "id" = $1',
    'UPDATE projects SET id = $1',
    'INSERT INTO users (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET id = EXCLUDED.id',
  ]) {
    expect(() => prepareAudit('postgres', 'alice', sql, [1])).toThrow(/immutable/i)
  }
})
