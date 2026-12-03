import { expect, test } from 'vitest'
import { isBuiltin } from 'node:module'
import { randomUUID } from 'node:crypto'
import { withAuditUser } from '../src/audit-actor.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { auditUpdate } from '../src/adapters/persistence/audit-update.js'

const context = { engine: 'postgres', table: 'users', now: '$2', actor: '$3' } as const

test('audit assignments handle nested and quoted SQL, preserving the filter and RETURNING', () => {
  const statement = `UPDATE users SET "display_name" = COALESCE('first, WHERE', 'last'), "created_by_user_id" = 'spoof'
    WHERE id = $1 RETURNING *`
  const sql = auditUpdate(statement, context)
  expect(sql).not.toContain('spoof')
  expect(sql).toContain(`COALESCE('first, WHERE', 'last')`)
  expect(sql).toContain('WHERE id = $1 RETURNING *')
  expect(sql).toContain('IS DISTINCT FROM')
  expect(() => auditUpdate('UPDATE users SET (id, display_name) = ($1, $2)', context)).toThrow()
  expect(() => auditUpdate('UPDATE users, workspaces SET display_name = $1', context)).toThrow()
})

test('lease comparisons use the stored precision and leave expiration checks untouched', () => {
  const sql = auditUpdate(`UPDATE execution_jobs SET lease_until = clock_timestamp() + interval '1 minute'
    WHERE lease_until > clock_timestamp()`, { ...context, table: 'execution_jobs' })
  expect(sql).toContain("CAST(statement_timestamp() + interval '1 minute' AS TIMESTAMPTZ(3))")
  expect(sql).toContain('WHERE lease_until > clock_timestamp()')
})

test('MySQL checks original values before changing data, comparing JSON as JSON', () => {
  const sql = auditUpdate('UPDATE idempotency_requests SET result = $1', {
    ...context, engine: 'mysql', table: 'idempotency_requests',
  })
  expect(sql).toContain('<=> CAST($1 AS JSON)')
  expect(sql.indexOf('updated_at =')).toBeLessThan(sql.indexOf('result = $1'))
  expect(sql.indexOf('updated_by_user_id =')).toBeLessThan(sql.indexOf('result = $1'))
})

const engines = [
  { name: 'PGlite', databaseUrl: undefined },
  ...(isBuiltin('node:sqlite') ? [{ name: 'SQLite', databaseUrl: 'sqlite::memory:' }] : []),
  ...(process.env.TEST_DATABASE_URL ? [{ name: 'external', databaseUrl: process.env.TEST_DATABASE_URL }] : []),
]

test.for(engines)('a batch JSON update only stamps the rows whose value changes ($name)', async (options, t) => {
  const db = await openDatabase(options)
  t.onTestFinished(() => db.close())
  const id = randomUUID()
  const value = JSON.stringify({ name: '资料', values: [3, 4] })
  await withAuditUser('author', () => db.transaction(async tx => {
    await tx.run('INSERT INTO users (user_id) VALUES ($1)', [id])
    await tx.run('INSERT INTO workspaces (workspace_id) VALUES ($1)', [id])
    await tx.run('INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ($1, $1)', [id])
    await tx.run(`INSERT INTO idempotency_requests (workspace_id, user_id, scope_id, operation, "key", payload_hash, result)
      VALUES ($1, $1, 'scope', 'request', 'a', 'hash', NULL), ($1, $1, 'scope', 'request', 'b', 'hash', $2)`, [id, value])
  }))
  const read = () => db.transaction(tx => tx.rows('SELECT * FROM idempotency_requests WHERE workspace_id = $1 ORDER BY "key"', [id]))
  const before = await read()
  await withAuditUser('editor', () => db.transaction(tx => tx.run(
    'UPDATE idempotency_requests SET result = $1 WHERE workspace_id = $2', [value, id],
  )))
  const after = await read()
  expect(after[0]).toMatchObject({
    result: JSON.parse(value), created_at: before[0]?.created_at, created_by_user_id: 'author', updated_by_user_id: 'editor',
  })
  expect(after[1]).toEqual(before[1])
  await db.transaction(tx => tx.run('UPDATE idempotency_requests SET created_by_user_id = $1 WHERE workspace_id = $2', ['spoof', id]))
  expect(await read()).toEqual(after)
})
