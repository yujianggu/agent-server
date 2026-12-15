import { isBuiltin } from 'node:module'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'
import { prepareSql, decodeRow } from '../src/adapters/persistence/portable-sql.js'

describe('repository SQL dialect', () => {
  const date = new Date('2025-03-10T01:20:31.412Z')

  it('binds repeated placeholders and preserves string literals, quoted names and user data', () => {
    const sql = `SELECT 'it''s $2::uuid now()', "$1", $2::timestamptz, $1, $2, $3, $4, $5, $6`
    const data = [date.toISOString(), date.toISOString(), false, ['测试'], null, "$6'; DROP TABLE users; --"]
    const sqlite = prepareSql('sqlite', sql, data)
    expect(sqlite.sql).toContain(`SELECT 'it''s $2::uuid now()', "$1", ?, ?, ?, ?, ?, ?, ?`)
    expect(sqlite.params).toEqual([+date, data[0], +date, 0, '["测试"]', null, data[5]])
    expect(prepareSql('mysql', 'SELECT $1', [date]).params).toEqual(['2025-03-10 01:20:31.412'])
    expect(() => prepareSql('mysql', 'SELECT $2', [1])).toThrow()
  })

  it('removes locks only for SQLite and preserves SKIP LOCKED on MySQL', () => {
    const query = 'SELECT * FROM t FOR NO KEY UPDATE OF t SKIP LOCKED'
    expect(prepareSql('sqlite', query).sql.trim()).toBe('SELECT * FROM t')
    expect(prepareSql('mysql', query).sql).toBe('SELECT * FROM t FOR UPDATE OF t SKIP LOCKED')
  })

  it('distinguishes duplicate-only handling from a regular write', () => {
    const query = 'INSERT INTO t (k) VALUES ($1) ON CONFLICT (k) DO NOTHING'
    expect(prepareSql('mysql', query, ['a'])).toMatchObject({ignoreDuplicate: true, params: ['a']})
    expect(prepareSql('sqlite', query, ['a']).sql).toContain('ON CONFLICT')
    expect(prepareSql('mysql', "SELECT 'ON CONFLICT DO NOTHING'").ignoreDuplicate).toBe(false)
  })

  it('decodes booleans, UTC instants, UTF-8 binary keys and JSON without coercing ordinary text', () => {
    expect(decodeRow({active: 0, pinned: 1, updated_at: +date, skillIds: '["a"]', label: '[1]',
      project_id: Buffer.from('研发'), expires_at: null})).toEqual({
      active: false, pinned: true, updated_at: date, skillIds: ['a'], label: '[1]', project_id: '研发', expires_at: null,
    })
  })

  it('decodes market sync fields and keeps absent metadata distinct from empty objects', () => {
    expect(decodeRow({
      sync_managed: 0n, synced_at: BigInt(+date), last_synced_at: date, lease_until: BigInt(+date),
      config_snapshot: Buffer.from('{"root":"技能"}'), plan: '[{"code":"report"}]',
      before_metadata: null, after_metadata: '{}', installation_metadata: '{"title":"Report"}',
      metadata_overrides: '{"tags":["demo"]}', upstream_version: '123',
    })).toEqual({
      sync_managed: false, synced_at: date, last_synced_at: date, lease_until: date,
      config_snapshot: { root: '技能' }, plan: [{ code: 'report' }],
      before_metadata: null, after_metadata: {}, installation_metadata: { title: 'Report' },
      metadata_overrides: { tags: ['demo'] }, upstream_version: '123',
    })
  })
})

const [major = 0, minor = 0] = process.versions.node.split('.').map(Number)
it.skipIf(major < 22 || major === 22 && minor < 13)('serializes SQLite writers and rolls back without a connection audit function', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sqlite-drivers-'))
  const file = join(dir, 'db.sqlite')
  const a = await openSqliteConnection(file)
  const b = await openSqliteConnection(file)
  try {
    expect(await a.transaction(tx => tx.rows("SELECT name FROM pragma_function_list WHERE name = 'agent_audit_user_id'"))).toEqual([])
    await a.transaction(tx => tx.exec('CREATE TABLE log (k TEXT UNIQUE)'))
    const write = (db: typeof a, key: string) => db.transaction(async tx => {
      await tx.run('INSERT INTO log VALUES ($1)', [key])
      await sleep(10)
    })
    await Promise.all([write(a, 'first'), write(a, 'second'), write(b, 'third')])
    await expect(a.transaction(async tx => {
      await tx.run("INSERT INTO log VALUES ('rollback')")
      await tx.run("INSERT INTO log VALUES ('first')")
    })).rejects.toMatchObject({ code: '23505' })
    expect(await a.transaction(tx => tx.rows('SELECT * FROM log ORDER BY k'))).toEqual(
      ['first', 'second', 'third'].map(k => ({ k })))
  } finally {
    await Promise.all([a.close(), b.close()])
    await rm(dir, { recursive: true })
  }
})

it.skipIf(!process.env.TEST_DATABASE_URL?.startsWith('mysql:'))('uses bound MySQL writes, explicit UTC time and duplicate-only conflict handling', async () => {
  const { openMysqlConnection } = await import('../src/adapters/persistence/mysql-connection.js')
  const db = await openMysqlConnection(process.env.TEST_DATABASE_URL!)
  try {
    await db.transaction(async tx => {
      await tx.exec(`CREATE TEMPORARY TABLE driver_probe (
        id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, owner_id INT UNIQUE, token VARCHAR(128) UNIQUE,
        enabled BOOLEAN, updated_at DATETIME(3), payload JSON, remote_key VARBINARY(32)
      )`)
      const at = new Date('2026-03-10T10:51:03.234Z')
      const insert = 'INSERT INTO driver_probe (owner_id,token,enabled,updated_at,payload,remote_key) VALUES ($1,$2,$3,$4,$5,$6)'
      const args = [8, "abc'", true, at, { name: 'test' }, '文件']
      expect(await tx.run(insert, args)).toBe(1)
      expect(await tx.run(insert + ' ON CONFLICT DO NOTHING', args)).toBe(0)
      const update = insert + ' ON CONFLICT (owner_id) DO UPDATE SET enabled = EXCLUDED.enabled'
      await tx.run(update, [8, args[1], false, ...args.slice(3)])
      await expect(tx.run(update, [9, ...args.slice(1)])).rejects.toMatchObject({ code: '23505' })
      await expect(tx.run(insert, args)).rejects.toMatchObject({ code: '23505' })
      expect(await tx.rows('SELECT * FROM driver_probe LIMIT $1', [5]))
        .toMatchObject([{ owner_id: 8, enabled: false, updated_at: at, payload: { name: 'test' }, remote_key: '文件' }])
    })
  } finally { await db.close() }
})

const targets = [
  { name: 'PGlite', databaseUrl: undefined },
  ...(isBuiltin('node:sqlite') ? [{ name: 'SQLite', databaseUrl: 'sqlite::memory:' }] : []),
  ...(process.env.TEST_DATABASE_URL ? [{ name: 'external', databaseUrl: process.env.TEST_DATABASE_URL }] : []),
]

it.each(targets)('$name preserves the market sync flag, UTC lease and JSON metadata', async ({ databaseUrl }) => {
  const db = await openDatabase({ databaseUrl })
  try {
    await db.transaction(async tx => {
      const flag = tx.engine === 'mysql' ? 'CAST($1 AS SIGNED)' : '$1::boolean'
      const instant = tx.engine === 'mysql' ? 'CAST($2 AS DATETIME(3))' : '$2::timestamptz'
      const lease = new Date('2026-06-16T10:35:12.345Z')
      const metadata = { title: '同步', sourceCode: 'example', tags: ['report'] }
      const rows = await tx.rows(`SELECT ${flag} AS sync_managed, ${instant} AS lease_until,
        $3::jsonb AS before_metadata, $4::jsonb AS installation_metadata`, [true, lease, '{}', metadata])
      expect(rows).toEqual([
        { sync_managed: true, lease_until: lease, before_metadata: {}, installation_metadata: metadata },
      ])
    })
  } finally { await db.close() }
})

it.each(targets)('$name reads 64-bit row ids losslessly beyond the JS safe integer range', async ({ databaseUrl }) => {
  const db = await openDatabase({ databaseUrl })
  try {
    await db.transaction(async tx => {
      const type = tx.engine === 'mysql' ? 'SIGNED' : 'BIGINT'
      for (const id of ['9007199254740993', '9223372036854775807']) {
        const [row] = await tx.rows(`SELECT CAST($1 AS ${type}) AS id`, [id])
        expect(row?.id).toBe(id)
      }
    })
  } finally { await db.close() }
})
