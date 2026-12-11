import { expect, test } from 'vitest'
import { isBuiltin } from 'node:module'
import { randomUUID } from 'node:crypto'
import { withAuditUser } from '../src/audit-actor.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { auditUpdate } from '../src/adapters/persistence/audit-update.js'
import { auditDatabase } from '../src/adapters/persistence/audit-transaction.js'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'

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
  expect(() => auditUpdate('UPDATE users, local_credentials SET display_name = $1', context)).toThrow()
})

test('lease comparisons use the stored precision and leave expiration checks untouched', () => {
  const sql = auditUpdate(`UPDATE execution_jobs SET lease_until = clock_timestamp() + interval '1 minute'
    WHERE lease_until > clock_timestamp()`, { ...context, table: 'execution_jobs' })
  expect(sql).toContain("CAST(statement_timestamp() + interval '1 minute' AS TIMESTAMP(3))")
  expect(sql).toContain('WHERE lease_until > clock_timestamp()')
})

test('PostgreSQL transactions preserve UTC instants and no-op timestamps on a non-UTC connection', async t => {
  const raw = await openPgliteConnection()
  t.onTestFinished(() => raw.close())
  await raw.transaction(tx => tx.exec("SET TIME ZONE 'Pacific/Honolulu'; SET DATESTYLE = 'SQL, DMY'"))
  await initialize(raw, 'postgres')
  const db = auditDatabase(raw)
  const login = new Date('2026-12-11T12:13:14.567Z')
  const read = async () => db.transaction(async tx => (await tx.rows(`
    SELECT last_login_at, updated_at, updated_by_user_id, current_setting('TimeZone') AS zone,
      created_at BETWEEN clock_timestamp() - interval '1 minute' AND clock_timestamp() AS recent
    FROM users WHERE user_id = 'timestamps'
  `))[0])
  await withAuditUser('author', () => db.transaction(tx => tx.run(
    "INSERT INTO users (user_id, last_login_at) VALUES ('timestamps', $1)", [login],
  )))
  const before = await read()
  expect(before).toMatchObject({ last_login_at: login, updated_at: expect.any(Date), updated_by_user_id: 'author', zone: 'UTC', recent: true })
  await withAuditUser('editor', () => db.transaction(tx => tx.run(
    "UPDATE users SET last_login_at = $1 WHERE user_id = 'timestamps'", [login],
  )))
  expect(await read()).toEqual(before)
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
    await tx.run(`INSERT INTO idempotency_requests (user_id, scope_id, operation, "key", payload_hash, result)
      VALUES ($1, 'scope', 'request', 'a', 'hash', NULL), ($1, 'scope', 'request', 'b', 'hash', $2)`, [id, value])
  }))
  const read = () => db.transaction(tx => tx.rows('SELECT * FROM idempotency_requests WHERE user_id = $1 ORDER BY "key"', [id]))
  const before = await read()
  await withAuditUser('editor', () => db.transaction(tx => tx.run(
    'UPDATE idempotency_requests SET result = $1 WHERE user_id = $2', [value, id],
  )))
  const after = await read()
  expect(after[0]).toMatchObject({
    result: JSON.parse(value), created_at: before[0]?.created_at, created_by_user_id: 'author', updated_by_user_id: 'editor',
  })
  expect(after[1]).toEqual(before[1])
  await db.transaction(tx => tx.run('UPDATE idempotency_requests SET created_by_user_id = $1 WHERE user_id = $2', ['spoof', id]))
  expect(await read()).toEqual(after)
})
