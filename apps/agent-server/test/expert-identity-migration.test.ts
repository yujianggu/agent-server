import { isBuiltin } from 'node:module'
import { expect, onTestFinished, test } from 'vitest'
import { schemaStatementsV62, schemaTables, schemaTablesV62, schemaVersion } from '../schema/index.mjs'
import type { Database, Transaction } from '../src/adapters/persistence/database.js'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { openMysqlConnection } from '../src/adapters/persistence/mysql-connection.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'

const mysqlUrl = process.env.TEST_EXPERT_MYSQL_URL
const engines = ['postgres', ...(isBuiltin('node:sqlite') ? ['sqlite'] as const : []), ...(mysqlUrl ? ['mysql'] as const : [])] as const
const timeout = mysqlUrl ? 120_000 : undefined
const expertId = '9007199254740993'
const previousId = '406a4e02-8ae1-4107-9074-64852765dc69'
const builtinId = 'a433c800-75c6-4dcd-921d-5315e562cb33'
const messageId = '517a4e02-8ae1-4107-9074-64852765dc69'
const turnId = '628a4e02-8ae1-4107-9074-64852765dc69'
const recordedAt = new Date('2026-12-01T02:00:00.123Z')

async function legacyDatabase(engine: (typeof engines)[number]) {
  const db = engine === 'postgres' ? await openPgliteConnection()
    : engine === 'sqlite' ? await openSqliteConnection(':memory:') : await openMysqlConnection(mysqlUrl!)
  onTestFinished(() => db.close())
  if (engine === 'mysql') {
    const readTables = (tx: Transaction) => tx.rows<{ table_name: string }>(`SELECT table_name AS table_name
      FROM information_schema.tables WHERE table_schema = DATABASE()`)
    if ((await db.transaction(readTables)).length) throw new Error('TEST_EXPERT_MYSQL_URL must point to an empty disposable database')
    const fixtureTables = new Set([...schemaTablesV62, ...schemaTables].flatMap(({ name }) => [name, `v63_next_${name}`, `v63_data_${name}`]))
    onTestFinished(() => db.transaction(async tx => {
      const tables = (await readTables(tx)).filter(({ table_name }) => fixtureTables.has(table_name))
      if (!tables.length) return
      await tx.exec('SET SESSION foreign_key_checks = 0')
      try {
        await tx.exec(`DROP TABLE ${tables.map(({ table_name }) => `\`${table_name.replaceAll('`', '``')}\``).join(', ')}`)
      } finally {
        await tx.exec('SET SESSION foreign_key_checks = 1')
      }
    }))
  }
  await db.transaction(async tx => {
    const definitions = schemaStatementsV62(engine)
    if (engine === 'mysql') for (const sql of definitions) await tx.exec(sql)
    else await tx.exec(definitions.join('\n'))
    await tx.exec(`INSERT INTO workspaces (workspace_id) VALUES ('workspace'), ('secondary')`)
    await tx.exec(`INSERT INTO users (user_id, username, display_name) VALUES ('owner', 'owner', 'Owner'), ('member', 'member', 'Member')`)
    await tx.exec(`INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('workspace', 'owner'), ('workspace', 'member'), ('secondary', 'owner')`)
    await tx.exec(`INSERT INTO projects (id, workspace_id, owner_user_id, name) VALUES (1, 'workspace', 'owner', 'Project')`)
  })
  return db
}

async function seedExpert(tx: Transaction, workspace: string, id: string) {
  await tx.run(`INSERT INTO experts (id, workspace_id, expert_id, owner_id, code, version, created_at, created_by_user_id)
    VALUES (CAST($1 AS BIGINT), $2, $3, 'owner', 'legacy-expert', $4, $5, 'owner')`,
  [id, workspace, previousId, tx.engine === 'mysql' ? null : 1, recordedAt])
  const emptyList = tx.engine === 'postgres' ? '{}' : '[]'
  await tx.run(`INSERT INTO expert_revisions (workspace_id, expert_id, version, name, description, category, instruction, skill_ids, plugin_ids)
    VALUES ($1, $2, 1, 'Expert', '', '', 'Instruction', $3, $3)`, [workspace, previousId, emptyList])
  if (tx.engine === 'mysql') await tx.run('UPDATE experts SET version = 1 WHERE id = CAST($1 AS BIGINT)', [id])
}

async function upgrade(db: Database, engine: (typeof engines)[number]) {
  if (engine === 'mysql') {
    const interrupted: Database = {
      ...db,
      transaction: use => db.transaction(tx => use({
        ...tx,
        async exec(sql) {
          await tx.exec(sql)
          if (sql.startsWith('RENAME TABLE')) throw new Error('Interrupted after MySQL schema swap')
        },
      })),
    }
    await expect(initialize(interrupted, engine)).rejects.toThrow('Interrupted after MySQL schema swap')
    expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 62 }])
    await initialize(db, engine)
    expect(await db.transaction(tx => tx.rows(`SELECT table_name FROM information_schema.tables
      WHERE table_schema = DATABASE() AND LEFT(table_name, 9) = 'v63_data_'`))).toEqual([])
  } else {
    const migrationDb: Database = engine === 'postgres' ? {
      ...db,
      transaction: use => db.transaction(async tx => {
        await tx.exec(`SET LOCAL TIME ZONE 'Asia/Shanghai'`)
        return use(tx)
      }),
    } : db
    await initialize(migrationDb, engine)
  }
  await initialize(db, engine)
}

test.each(engines)('migrates %s v62 expert references to the existing bigint key', async engine => {
  const db = await legacyDatabase(engine)
  await db.transaction(async tx => {
    await seedExpert(tx, 'workspace', expertId)
    await seedExpert(tx, 'secondary', '2')
    await tx.run(`INSERT INTO expert_shares (workspace_id, expert_id, user_id) VALUES ('workspace', $1, 'member')`, [previousId])
    await tx.run(`INSERT INTO expert_pins (workspace_id, expert_id, user_id) VALUES ('workspace', $1, 'member'), ('secondary', $1, 'owner')`, [previousId])
    await tx.run(`INSERT INTO expert_market_listings (workspace_id, expert_id, version, listed)
      VALUES ('workspace', $1, 1, TRUE)`, [previousId])
    await tx.run(`INSERT INTO expert_market_installs (workspace_id, expert_id, user_id, version)
      VALUES ('workspace', $1, 'member', 1)`, [previousId])
    await tx.run(`INSERT INTO expert_availability_events (workspace_id, expert_id, actor_id, enabled, reason)
      VALUES ('workspace', $1, 'owner', FALSE, 'History')`, [previousId])
    await tx.run(`INSERT INTO conversations (id, workspace_id, owner_id, project_id, title, provider_id, default_expert_id, last_event_seq)
      VALUES (1, 'workspace', 'owner', 1, 'History', 'codex', $1, 1)`, [previousId.toUpperCase()])
    await tx.run(`INSERT INTO messages (message_id, workspace_id, conversation_id, message_seq, role, body)
      VALUES ($1, 'workspace', 1, 1, 'user', 'Question')`, [messageId])
    await tx.run(`INSERT INTO turns (turn_id, workspace_id, conversation_id, user_message_id, expert_id, expert_name, expert_version, status)
      VALUES ($1, 'workspace', 1, $2, $3, 'Expert', 1, 'completed')`, [turnId, messageId, previousId])
    await tx.run(`INSERT INTO conversation_events (workspace_id, conversation_id, seq, turn_id, type, payload)
      VALUES ('workspace', 1, 1, $1, 'turn.finished', $2)`, [turnId, JSON.stringify({ turn: { expert: { id: previousId, name: 'Expert', version: 1 } } })])
    await tx.run(`INSERT INTO idempotency_requests (workspace_id, user_id, scope_id, operation, "key", payload_hash, result)
      VALUES ('workspace', 'owner', 'workspace', 'create-expert', 'create-key', 'hash', $1)`, [JSON.stringify({ expertId: previousId })])
    if (engine === 'postgres') await tx.rows(`SELECT setval(pg_get_serial_sequence('experts', 'id'), CAST($1 AS BIGINT))`, ['9007199254740995'])
    if (engine === 'sqlite') await tx.run(`UPDATE sqlite_sequence SET seq = 10 WHERE name = 'conversations'`)
    if (engine === 'mysql') await tx.exec('ALTER TABLE experts AUTO_INCREMENT = 9007199254740996')
  })

  await upgrade(db, engine)
  await db.transaction(async tx => {
    expect(await tx.rows('SELECT version FROM schema_migrations')).toEqual([{ version: schemaVersion }])
    expect(await tx.rows(`SELECT id, created_at, created_by_user_id FROM experts WHERE workspace_id = 'workspace'`))
      .toEqual([{ id: expertId, created_at: recordedAt, created_by_user_id: 'owner' }])
    for (const table of ['expert_revisions', 'expert_pins', 'expert_shares', 'expert_market_listings', 'expert_market_installs', 'expert_availability_events', 'turns']) {
      expect(await tx.rows(`SELECT expert_id FROM "${table}" WHERE workspace_id = 'workspace'`)).toEqual([{ expert_id: expertId }])
    }
    expect(await tx.rows(`SELECT expert_id FROM expert_pins WHERE workspace_id = 'secondary'`)).toEqual([{ expert_id: 2 }])
    expect(await tx.rows('SELECT default_expert_id FROM conversations')).toEqual([{ default_expert_id: expertId }])
    expect(await tx.rows('SELECT type, payload FROM conversation_events')).toEqual([
      { type: 'turn.finished', payload: { turn: { expert: { id: expertId, name: 'Expert', version: 1 } } } },
    ])
    expect(await tx.rows('SELECT payload_hash, result FROM idempotency_requests')).toEqual([
      { payload_hash: 'hash', result: { expertId } },
    ])
    if (engine === 'postgres') {
      expect(await tx.rows(`SELECT nextval(pg_get_serial_sequence('experts', 'id')) AS next`)).toEqual([{ next: '9007199254740996' }])
    } else if (engine === 'sqlite') {
      expect(await tx.rows(`INSERT INTO conversations (workspace_id, owner_id, project_id, title, provider_id)
        VALUES ('workspace', 'owner', 1, 'New chat', 'codex') RETURNING id`)).toEqual([{ id: 11 }])
    } else {
      await tx.run(`INSERT INTO experts (workspace_id, owner_id, code) VALUES ('workspace', 'owner', 'new-expert')`)
      expect(await tx.rows(`SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id`)).toEqual([{ id: '9007199254740996' }])
    }
  })
  await expect(db.transaction(tx => tx.rows('SELECT expert_id FROM experts'))).rejects.toThrow(/expert_id/)
}, timeout)

test.each(engines)('preserves a retired builtin expert referenced by %s v62 chat history', async engine => {
  const db = await legacyDatabase(engine)
  await db.transaction(async tx => {
    await seedExpert(tx, 'workspace', expertId)
    await tx.run(`INSERT INTO conversations (id, workspace_id, owner_id, project_id, title, provider_id, default_expert_id)
      VALUES (1, 'workspace', 'owner', 1, 'Old builtin chat', 'codex', $1)`, [builtinId])
    await tx.run(`INSERT INTO messages (message_id, workspace_id, conversation_id, message_seq, role, body)
      VALUES ($1, 'workspace', 1, 1, 'user', 'Question')`, [messageId])
    await tx.run(`INSERT INTO turns (turn_id, workspace_id, conversation_id, user_message_id, expert_id, expert_name, expert_version, expert_access_source, status)
      VALUES ($1, 'workspace', 1, $2, $3, '架构设计', 1, 'builtin', 'completed')`, [turnId, messageId, builtinId])
    await tx.run(`INSERT INTO expert_pins (workspace_id, expert_id, user_id) VALUES ('workspace', $1, 'member')`, [builtinId])
  })

  await initialize(db, engine)
  const saved = await db.transaction(tx => tx.rows(`SELECT expert.code, expert.enabled, expert.removed_at IS NOT NULL AS removed,
    turn.expert_name, turn.expert_access_source FROM experts expert
    JOIN conversations chat ON chat.default_expert_id = expert.id
    JOIN turns turn ON turn.expert_id = expert.id
    JOIN expert_pins pin ON pin.expert_id = expert.id
    JOIN expert_revisions revision ON revision.expert_id = expert.id AND revision.version = expert.version`))
  expect(saved).toMatchObject([{ code: 'architecture-design', enabled: false, expert_name: '架构设计', expert_access_source: 'builtin' }])
  expect(saved[0]?.removed).toBeTruthy()
  expect(await db.transaction(tx => tx.rows('SELECT name FROM expert_revisions WHERE expert_id = CAST($1 AS BIGINT)', [expertId])))
    .toEqual([{ name: 'Expert' }])
}, timeout)

test.each(engines)('rejects unmapped %s expert references without changing v62 data', async engine => {
  const db = await legacyDatabase(engine)
  await db.transaction(async tx => {
    await seedExpert(tx, 'secondary', '2')
    await tx.run(`INSERT INTO conversations (id, workspace_id, owner_id, project_id, title, provider_id, default_expert_id)
      VALUES (1, 'workspace', 'owner', 1, 'Wrong workspace', 'codex', $1)`, [previousId])
  })
  await expect(initialize(db, engine)).rejects.toThrow(/Cannot migrate expert reference.*conversations/)
  await db.transaction(async tx => {
    expect(await tx.rows('SELECT version FROM schema_migrations')).toEqual([{ version: 62 }])
    expect(await tx.rows('SELECT default_expert_id FROM conversations')).toEqual([{ default_expert_id: previousId }])
  })
}, timeout)
