import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { withAuditUser } from '../src/audit-actor.js'
import { openDatabase, type Transaction } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'
import { expertMarketTaxonomySeedStatements, renderDatabaseSchema, schemaStatements, schemaTables, schemaVersion } from '../schema/index.mjs'

async function readAudit(tx: Transaction, table: 'users' | 'turns', businessId: string) {
  const [row] = await tx.rows(`SELECT id, created_at, created_by_user_id, updated_at, updated_by_user_id
    FROM ${table} WHERE ${table === 'users' ? 'user_id' : 'turn_id'} = $1`, [businessId])
  return row
}

const engines = [
  { name: 'PGlite', databaseUrl: undefined },
  ...(isBuiltin('node:sqlite') ? [{ name: 'SQLite', databaseUrl: 'sqlite::memory:' }] : []),
  ...(process.env.TEST_DATABASE_URL ? [{ name: 'external', databaseUrl: process.env.TEST_DATABASE_URL }] : []),
]

test.for(engines)('preserves audit metadata across no-op and real changes ($name)', async (options, t) => {
  const db = await openDatabase(options)
  t.onTestFinished(() => db.close())
  await db.transaction(async tx => {
    const query = tx.engine === 'sqlite'
      ? `SELECT name FROM main.sqlite_schema WHERE type = 'trigger'
         UNION ALL SELECT name FROM temp.sqlite_schema WHERE type = 'trigger'`
      : `SELECT trigger_name FROM information_schema.triggers
         WHERE trigger_schema = ${tx.engine === 'mysql' ? 'DATABASE()' : 'current_schema()'}`
    expect(await tx.rows(query)).toEqual([])
    const [marker] = await tx.rows('SELECT * FROM schema_migrations')
    expect(marker).toMatchObject({
      version: schemaVersion, created_by_user_id: 'system', updated_by_user_id: 'system',
      created_at: expect.any(Date), updated_at: expect.any(Date),
    })
    expect(marker?.updated_at).toEqual(marker?.created_at)
  })
  const workspace = randomUUID()
  const owner = randomUUID()
  const message = randomUUID()
  const conversation = randomUUID()
  const turn = randomUUID()
  const before = await withAuditUser(owner, () => db.transaction(async (tx) => {
    await tx.rows("INSERT INTO users (user_id, display_name, created_by_user_id) VALUES ($1, 'Member', 'forged')", [owner])
    await tx.rows('INSERT INTO workspaces (workspace_id) VALUES ($1)', [workspace])
    await tx.rows('INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ($1, $2)', [workspace, owner])
    await tx.rows(`INSERT INTO conversations (conversation_id, workspace_id, owner_id, title, provider_id)
      VALUES ($1, $2, $3, 'Title', 'codex')`, [conversation, workspace, owner])
    await tx.rows(`INSERT INTO messages (message_id, workspace_id, conversation_id, message_seq, role, body)
      VALUES ($1, $2, $3, 1, 'user', 'Hello')`, [message, workspace, conversation])
    await tx.rows(`INSERT INTO turns (turn_id, workspace_id, conversation_id, user_message_id, status)
      VALUES ($1, $2, $3, $4, 'queued')`, [turn, workspace, conversation, message])
    return readAudit(tx, 'users', owner)
  }))
  expect(before).toMatchObject({
    created_at: expect.any(Date), updated_at: expect.any(Date), created_by_user_id: owner, updated_by_user_id: owner,
  })
  await db.transaction(async (tx) => {
    const originalTurn = await readAudit(tx, 'turns', turn)
    await tx.rows("UPDATE turns SET status = 'queued' WHERE turn_id = $1", [turn])
    expect(await readAudit(tx, 'turns', turn)).toEqual(originalTurn)
    await tx.rows(`UPDATE users SET display_name = 'Member', created_by_user_id = 'forged',
      created_at = NULL, updated_by_user_id = 'forged', updated_at = NULL WHERE user_id = $1`, [owner])
    expect(await readAudit(tx, 'users', owner)).toEqual(before)
    await tx.rows("UPDATE users SET display_name = 'Renamed' WHERE user_id = $1", [owner])
    expect(await readAudit(tx, 'users', owner)).toMatchObject({
      created_at: before?.created_at, created_by_user_id: owner, updated_by_user_id: 'system', updated_at: expect.any(Date),
    })
  })
  const editor = randomUUID()
  await withAuditUser(editor, () => db.transaction(async tx => {
    const previous = await readAudit(tx, 'users', owner)
    const upsert = `INSERT INTO users (user_id, display_name) VALUES ($1, $2)
      ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name`
    await tx.run(upsert, [owner, 'Renamed'])
    expect(await readAudit(tx, 'users', owner)).toEqual(previous)
    await tx.run(upsert, [owner, 'Edited'])
    expect(await readAudit(tx, 'users', owner)).toMatchObject({
      id: before?.id, created_at: before?.created_at, created_by_user_id: owner,
      updated_by_user_id: editor, updated_at: expect.any(Date),
    })
  }))
})

test('rejects legacy databases before any changes', async (t) => {
  const db = await openPgliteConnection()
  t.onTestFinished(() => db.close())
  await db.transaction(tx => tx.exec('CREATE TABLE schema_migrations (version integer PRIMARY KEY); INSERT INTO schema_migrations VALUES (20)'))
  await expect(initialize(db, 'postgres')).rejects.toThrow(/empty database/)
  expect(await db.transaction(tx => tx.rows('SELECT * FROM schema_migrations'))).toEqual([{ version: 20 }])
  expect(await db.transaction(tx => tx.rows('SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()')))
    .toEqual([{ table_name: 'schema_migrations' }])
})

test('accepts the standalone CLI schema, rejects partial installs and v22 without modifying them', async (t) => {
  const db = await openPgliteConnection()
  t.onTestFinished(() => db.close())
  await db.transaction(tx => tx.exec(renderDatabaseSchema('postgres').replace(/^BEGIN;|COMMIT;\s*$/g, '')))
  await initialize(db, 'postgres')
  await db.transaction(tx => tx.exec('UPDATE schema_migrations SET version = 22'))
  await expect(initialize(db, 'postgres')).rejects.toThrow(/unexpected or missing version/)
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 22 }])
  await db.transaction(tx => tx.exec(`UPDATE schema_migrations SET version = ${schemaVersion}`))
  await db.transaction(tx => tx.exec('ALTER TABLE users DROP COLUMN display_name'))
  await expect(initialize(db, 'postgres')).rejects.toThrow(/empty database/)
})

test.for(['postgres', ...(isBuiltin('node:sqlite') ? ['sqlite'] : [])] as ('postgres' | 'sqlite')[])(
  'upgrades v23 expert categories in place (%s)', async (engine, t) => {
    const db = await (engine === 'postgres' ? openPgliteConnection() : openSqliteConnection(':memory:'))
    t.onTestFinished(() => db.close())
    const engineering = randomUUID()
    const custom = randomUUID()
    await db.transaction(async tx => {
      const schema = renderDatabaseSchema(engine).replace(/^(?:PRAGMA foreign_keys = ON;|BEGIN;|COMMIT;)$/gm, '')
      await tx.exec(schema)
      await tx.exec('ALTER TABLE expert_folders DROP COLUMN icon')
      await tx.exec('ALTER TABLE expert_folders DROP COLUMN description')
      await tx.exec('ALTER TABLE expert_revisions DROP COLUMN icon')
      await tx.exec('UPDATE schema_migrations SET version = 23')
      await tx.exec("INSERT INTO workspaces (workspace_id) VALUES ('team')")
      await tx.exec("INSERT INTO expert_category_initializations (workspace_id) VALUES ('team')")
      await tx.run(`INSERT INTO expert_folders (workspace_id, folder_id, name, name_key, default_kind)
        VALUES ('team', $1, '研发', '研发', 'engineering'), ('team', $2, '交付', '交付', NULL)`, [engineering, custom])
    })
    await initialize(db, engine)
    await db.transaction(async tx => {
      expect(await tx.rows('SELECT version FROM schema_migrations')).toEqual([{ version: schemaVersion }])
      expect(await tx.rows('SELECT folder_id, name, icon, description FROM expert_folders ORDER BY id')).toEqual([
        { folder_id: engineering, name: '研发', icon: 'code', description: expect.stringMatching(/研发/) },
        { folder_id: custom, name: '交付', icon: 'folder', description: '' },
      ])
      await tx.run("UPDATE expert_folders SET icon = 'book', description = '' WHERE folder_id = $1", [engineering])
    })
    await initialize(db, engine)
    expect(await db.transaction(tx => tx.rows('SELECT icon, description FROM expert_folders WHERE folder_id = $1', [engineering])))
      .toEqual([{ icon: 'book', description: '' }])
  },
)

test.for(['postgres', ...(isBuiltin('node:sqlite') ? ['sqlite'] : [])] as ('postgres' | 'sqlite')[])(
  'adds the market catalog to a v30 database without altering its workspace data (%s)', async (engine, t) => {
    const db = await (engine === 'postgres' ? openPgliteConnection() : openSqliteConnection(':memory:'))
    t.onTestFinished(() => db.close())
    await db.transaction(async tx => {
      const schema = renderDatabaseSchema(engine).replace(/^(?:PRAGMA foreign_keys = ON;|BEGIN;|COMMIT;)$/gm, '')
      await tx.exec(schema)
      await tx.exec('DROP TABLE IF EXISTS market_items')
      await tx.exec('DROP TABLE IF EXISTS market_sources')
      await tx.exec('UPDATE schema_migrations SET version = 30')
      await tx.exec("INSERT INTO workspaces (workspace_id, name) VALUES ('team', '团队')")
    })
    await initialize(db, engine)
    await initialize(db, engine)
    await db.transaction(async tx => {
      expect(await tx.rows('SELECT version FROM schema_migrations')).toEqual([{ version: schemaVersion }])
      expect(await tx.rows('SELECT workspace_id, name FROM workspaces')).toEqual([{ workspace_id: 'team', name: '团队' }])
      expect(await tx.rows('SELECT source_code FROM market_sources')).toEqual([])
      expect(await tx.rows('SELECT item_id FROM market_items')).toEqual([])
    })
  },
)

test.for(['postgres', ...(isBuiltin('node:sqlite') ? ['sqlite'] : [])] as ('postgres' | 'sqlite')[])(
  'upgrades v32 project chats and holds ambiguous personal history for review (%s)', async (engine, t) => {
    const db = await (engine === 'postgres' ? openPgliteConnection() : openSqliteConnection(':memory:'))
    t.onTestFinished(() => db.close())
    const ids = Array.from({ length: 5 }, () => randomUUID())
    await db.transaction(async tx => {
      const legacy = schemaStatements(engine).map(statement => statement.startsWith('CREATE TABLE "conversations"')
        ? statement.split('\n').filter(line => !/removed_project_id|project_scope_unverified/.test(line)).join('\n') : statement)
      await tx.exec(legacy.join('\n'))
      await tx.exec('UPDATE schema_migrations SET version = 32')
      await tx.exec("INSERT INTO workspaces (workspace_id) VALUES ('team')")
      await tx.exec("INSERT INTO users (user_id, display_name) VALUES ('owner', 'Owner'), ('other', 'Other')")
      await tx.exec("INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('team', 'owner'), ('team', 'other')")
      const createdAt = new Date('2025-01-01')
      const removedAt = new Date('2025-04-01')
      await tx.run(`INSERT INTO projects (workspace_id, project_id, name, created_at, removed_at)
        VALUES ('team', 'removed', 'Removed project', $1, $2), ('team', 'live', 'Live project', $1, NULL)`, [createdAt, removedAt])
      await tx.run(`INSERT INTO project_memberships (workspace_id, project_id, user_id, active, created_at)
        VALUES ('team', 'removed', 'owner', FALSE, $1)`, [createdAt])
      for (const [i, id] of ids.entries()) {
        await tx.run(`INSERT INTO conversations (conversation_id, workspace_id, owner_id, title, provider_id, project_id, created_at)
          VALUES ($1, 'team', $2, $3, 'codex', $4, $5)`, [id, i === 3 ? 'other' : 'owner', 'Chat ' + i,
          i === 0 ? 'live' : null, i === 2 ? new Date('2025-06-01') : new Date('2025-02-01')])
      }
      await tx.run(`INSERT INTO scheduled_tasks (task_id, workspace_id, owner_id, conversation_id, name, prompt,
        frequency, start_at, time_zone, status) VALUES ($1, 'team', 'owner', $2, 'Task', 'Run', 'once', $3, 'UTC', 'completed')`,
        [randomUUID(), ids[4], createdAt])
    })
    await initialize(db, engine)
    await initialize(db, engine)
    const rows = await db.transaction(tx => tx.rows(
      'SELECT project_id, removed_project_id, project_scope_unverified FROM conversations ORDER BY title'))
    expect(rows).toEqual([
      { project_id: 'live', removed_project_id: null, project_scope_unverified: false },
      { project_id: null, removed_project_id: null, project_scope_unverified: true },
      { project_id: null, removed_project_id: null, project_scope_unverified: false },
      { project_id: null, removed_project_id: null, project_scope_unverified: false },
      { project_id: null, removed_project_id: null, project_scope_unverified: false },
    ])
    const store = new Store(db)
    const actor = { workspaceId: 'team', userId: 'owner' }
    const ambiguousChat = ids[1]!
    expect((await store.detail(actor, ambiguousChat, 10)).conversation.executionReadOnly).toBe(true)
    await expect(store.submit(actor, 'resume', { text: 'continue' }, ambiguousChat)).rejects.toMatchObject({ code: 'PROJECT_CHAT_READ_ONLY' })
  },
)

test.for(['postgres', ...(isBuiltin('node:sqlite') ? ['sqlite'] : [])] as ('postgres' | 'sqlite')[])(
  'classifies v31 market sources and separates mixed catalogs without losing their cards (%s)', async (engine, t) => {
    const db = await (engine === 'postgres' ? openPgliteConnection() : openSqliteConnection(':memory:'))
    t.onTestFinished(() => db.close())
    const cards = ['plugin', 'skill', 'skill'].map(kind => ({ id: randomUUID(), kind }))
    await db.transaction(async tx => {
      const legacy = schemaStatements(engine).map(statement => statement.startsWith('CREATE TABLE "market_sources"')
        ? statement.split('\n').filter(line => !line.includes('"kind"')).join('\n') : statement)
      await tx.exec(legacy.join('\n'))
      await tx.exec('UPDATE schema_migrations SET version = 31')
      await tx.exec("INSERT INTO workspaces (workspace_id) VALUES ('team')")
      for (const code of ['shared', 'shared-skill', 'openai-skills', 'quality']) {
        const now = engine === 'postgres' ? "'2026-12-01T00:00:00Z'" : '1796083200000'
        await tx.run(`INSERT INTO market_sources (workspace_id, source_code, name, name_key, git_provider, repo_url, default_branch,
          created_at, updated_at, created_by_user_id, updated_by_user_id)
          VALUES ('team', $1, $1, $1, 'gitlab', 'https://git.example.com/team/catalog', 'release', ${now}, ${now}, 'owner', 'editor')`, [code])
      }
      for (const [index, card] of cards.entries()) {
        const now = engine === 'postgres' ? "'2026-12-01T00:00:00Z'" : '1796083200000'
        const tags = engine === 'postgres' ? "'{}'" : "'[]'"
        await tx.run(`INSERT INTO market_items (workspace_id, item_id, kind, source_code, title, summary, tags, repo_path,
          created_at, updated_at, created_by_user_id, updated_by_user_id)
          VALUES ('team', $1, $2, $3, 'Card', 'Summary', ${tags}, 'path', ${now}, ${now}, 'owner', 'editor')`,
        [card.id, card.kind, index < 2 ? 'shared' : 'quality'])
      }
    })
    await initialize(db, engine)
    await initialize(db, engine)
    await db.transaction(async tx => {
      expect(await tx.rows('SELECT version FROM schema_migrations')).toEqual([{ version: schemaVersion }])
      const sources = await tx.rows('SELECT source_code, kind, default_branch FROM market_sources ORDER BY source_code')
      expect(sources).toEqual([
        { source_code: 'openai-skills', kind: 'skill', default_branch: 'release' },
        { source_code: 'quality', kind: 'skill', default_branch: 'release' },
        { source_code: 'shared', kind: 'plugin', default_branch: 'release' },
        { source_code: 'shared-skill', kind: 'plugin', default_branch: 'release' },
        { source_code: 'shared-skill-2', kind: 'skill', default_branch: 'release' },
      ])
      for (const [index, card] of cards.entries()) {
        expect(await tx.rows('SELECT kind, source_code, status, updated_by_user_id FROM market_items WHERE item_id = $1', [card.id]))
          .toEqual([{ kind: card.kind, source_code: ['shared', 'shared-skill-2', 'quality'][index], status: 'draft', updated_by_user_id: 'editor' }])
      }
    })
  },
)

test.skipIf(!isBuiltin('node:sqlite'))('SQLite application writes remain audited after reopening a CLI-created database', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-audit-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const filename = join(root, 'store.db')
  const { DatabaseSync } = await import('node:sqlite')
  const cli = new DatabaseSync(filename)
  try { cli.exec(renderDatabaseSchema('sqlite')) } finally { cli.close() }
  const options = { databaseUrl: `sqlite:${filename}` }
  const first = await openDatabase(options)
  try {
    await withAuditUser('creator', () => first.transaction(tx => tx.exec("INSERT INTO users (user_id) VALUES ('user')")))
  } finally {
    await first.close()
  }
  const second = await openDatabase(options)
  try {
    await withAuditUser('editor', () => second.transaction(async tx => {
      await tx.exec("UPDATE users SET display_name = 'Edited' WHERE user_id = 'user'")
      expect(await readAudit(tx, 'users', 'user')).toMatchObject({ created_by_user_id: 'creator', updated_by_user_id: 'editor' })
      await tx.exec('DELETE FROM schema_migrations')
    }))
  } finally {
    await second.close()
  }
  await expect(openDatabase(options)).rejects.toThrow(/unexpected or missing version/)
})

test('MySQL releases the schema lock and does not mark an interrupted install complete', async () => {
  const writes: string[] = []
  const tx: Transaction = {
    async rows<T extends Record<string, unknown>>(sql: string) {
      return (sql.includes('GET_LOCK') ? [{ acquired: 1 }] : []) as unknown as T[]
    },
    async run() { throw new Error('unexpected write') },
    async exec(sql) {
      writes.push(sql)
      if (sql.startsWith('ALTER TABLE')) throw new Error('simulated DDL error')
    },
  }
  const db = { transaction: <T>(run: (tx: Transaction) => Promise<T>) => run(tx), async close() {} }
  await expect(initialize(db, 'mysql')).rejects.toThrow('simulated DDL error')
  expect(writes.at(-1)).toContain('RELEASE_LOCK')
  expect(writes.some(sql => sql.startsWith('INSERT INTO schema_migrations'))).toBe(false)
})

test('MySQL resumes a category schema upgrade and commits it before unlocking', async () => {
  const foreignKeys = schemaStatements('mysql').flatMap(statement => {
    const name = /ADD CONSTRAINT `([^`]+)`/.exec(statement)?.[1]
    return name ? [{ name }] : []
  })
  const fields = schemaTables.flatMap(table => table.columns
    .filter(column => table.name !== 'expert_folders' || column.name !== 'description')
    .map(column => ({
      table_name: table.name, column_name: column.name,
      is_primary: Number(column.name === 'id'), generated_bigint: Number(column.name === 'id'),
    })))
  const statements: string[] = []
  const tx: Transaction = {
    async rows<T extends Record<string, unknown>>(sql: string) {
      const rows = sql.includes('GET_LOCK') ? [{ acquired: 1 }]
        : sql.includes('referential_constraints') ? foreignKeys
        : sql.includes('information_schema.statistics') ? schemaStatements('mysql').flatMap(statement => {
          const name = /CREATE INDEX `([^`]+)` ON `market_(?:sources|items)`/.exec(statement)?.[1]
          return name ? [{ name }] : []
        })
        : sql.includes('information_schema') ? fields : [{ version: 23 }]
      return rows as unknown as T[]
    },
    async run(sql) { statements.push(sql); return 1 },
    async exec(sql) { statements.push(sql) },
  }
  await initialize({ transaction: run => run(tx), async close() {} }, 'mysql')
  expect(statements.filter(sql => sql.startsWith('ALTER TABLE'))).toEqual([
    expect.stringContaining('ADD COLUMN description'),
  ])
  expect(statements).toEqual([
    expect.stringContaining('ADD COLUMN description'),
    'START TRANSACTION',
    expect.stringContaining('UPDATE expert_folders'),
    expect.stringContaining('UPDATE expert_folders'),
    ...expertMarketTaxonomySeedStatements('mysql'),
    expect.stringContaining('UPDATE expert_market_categories SET enabled = FALSE'),
    expect.stringContaining('UPDATE conversations SET project_scope_unverified'),
    expect.stringContaining('UPDATE schema_migrations'),
    'COMMIT',
    expect.stringContaining('RELEASE_LOCK'),
  ])
})

test('MySQL resumes v30 after table creation and adds missing market indexes and foreign keys', async () => {
  const fields = schemaTables.flatMap(table => table.columns.map(column => ({
    table_name: table.name, column_name: column.name,
    is_primary: Number(column.name === 'id'), generated_bigint: Number(column.name === 'id'),
  })))
  const statements: string[] = []
  const tx: Transaction = {
    async rows<T extends Record<string, unknown>>(sql: string) {
      const rows = sql.includes('GET_LOCK') ? [{ acquired: 1 }]
        : sql.includes('referential_constraints') ? [{ name: 'market_sources_workspace_fkey' }]
        : sql.includes('information_schema.statistics') ? [{ name: 'market_source_list' }]
        : sql.includes('information_schema') ? fields : [{ version: 30 }]
      return rows as unknown as T[]
    },
    async run(sql) { statements.push(sql); return 1 },
    async exec(sql) { statements.push(sql) },
  }
  await initialize({ transaction: run => run(tx), async close() {} }, 'mysql')
  expect(statements).toEqual([
    expect.stringContaining('CREATE INDEX `market_item_list`'),
    expect.stringContaining('CREATE INDEX `market_item_source_list`'),
    expect.stringContaining('CREATE INDEX `market_item_category_list`'),
    expect.stringContaining('ADD CONSTRAINT `market_items_source_fkey`'),
    'START TRANSACTION',
    expect.stringContaining('UPDATE conversations SET project_scope_unverified'),
    expect.stringContaining('UPDATE schema_migrations'),
    'COMMIT',
    expect.stringContaining('RELEASE_LOCK'),
  ])
})
