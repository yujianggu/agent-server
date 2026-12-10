import { isBuiltin } from 'node:module'
import { expect, onTestFinished, test } from 'vitest'
import { schemaStatementsV65 } from '../schema/index.mjs'
import { auditDatabase } from '../src/adapters/persistence/audit-transaction.js'
import { HomeWorkItemQueries } from '../src/adapters/persistence/home-work-items.js'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { MarketQueries } from '../src/adapters/persistence/market.js'
import { requestPayloadHash } from '../src/adapters/persistence/idempotency.js'
import type { Database, Engine, Transaction } from '../src/adapters/persistence/database.js'
import { openMysqlConnection } from '../src/adapters/persistence/mysql-connection.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'

const mysqlUrl = process.env.TEST_RECORD_MYSQL_URL
const engines: Engine[] = ['postgres', ...(isBuiltin('node:sqlite') ? ['sqlite'] as const : []), ...(mysqlUrl ? ['mysql'] as const : [])]
const observed = new Date('2026-12-01T02:00:00.123Z')
const work = { id: '9007199254740993', legacy: 'E2915F73-E69A-46ED-AE87-17B13F211103' }
const folder = { id: '9007199254740995', legacy: 'C3915F73-E69A-46ED-AE87-17B13F211104' }
const card = { id: '9007199254740997', legacy: 'A4915F73-E69A-46ED-AE87-17B13F211105' }
const itemInput = { kind: 'issue', title: '历史工作项', task: '核对原记录' } as const
const receipt = {
  ...itemInput, id: work.id, summary: null, source: null, reference: null, dueDate: null,
  completionNote: null, completedAt: null, updatedAt: observed.toISOString(),
}
const commit = 'a'.repeat(40)

async function open(engine: Engine) {
  const db = engine === 'postgres' ? await openPgliteConnection()
    : engine === 'sqlite' ? await openSqliteConnection(':memory:') : await openMysqlConnection(mysqlUrl!)
  onTestFinished(() => db.close())
  if (engine === 'mysql') {
    const tables = (tx: Transaction) => tx.rows<{ table_name: string }>(`SELECT table_name AS table_name
      FROM information_schema.tables WHERE table_schema = DATABASE()`)
    if ((await db.transaction(tables)).length) throw new Error('TEST_RECORD_MYSQL_URL must point to an empty disposable database')
    onTestFinished(() => db.transaction(async tx => {
      const names = (await tables(tx)).map(({ table_name }) => table_name)
      if (!names.length) return
      await tx.exec('SET SESSION foreign_key_checks = 0')
      try { await tx.exec(`DROP TABLE ${names.map(name => '"' + name.replaceAll('"', '""') + '"').join(', ')}`) }
      finally { await tx.exec('SET SESSION foreign_key_checks = 1') }
    }))
  }
  await db.transaction(async tx => {
    const statements = schemaStatementsV65(engine)
    if (engine === 'mysql') for (const statement of statements) await tx.exec(statement)
    else await tx.exec(statements.join('\n'))
  })
  return db
}

async function seed(tx: Transaction) {
  await tx.exec("INSERT INTO workspaces (workspace_id) VALUES ('workspace'), ('second')")
  await tx.exec("INSERT INTO users (user_id, username, display_name) VALUES ('owner', 'owner', 'Owner')")
  await tx.exec("INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('workspace', 'owner'), ('second', 'owner')")
  await tx.run(`INSERT INTO home_work_items (id, work_item_id, workspace_id, user_id, kind, title, task,
    created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES (CAST($1 AS BIGINT), $2, 'workspace', 'owner', 'issue', $3, $4, $5, $5, 'owner', 'owner')`,
  [work.id, work.legacy, itemInput.title, itemInput.task, observed])
  await tx.run(`INSERT INTO idempotency_requests (workspace_id,user_id,scope_id,operation,"key",payload_hash,result)
    VALUES ('workspace','owner','home','create-work-item','create-work', $1, $2)`,
  [requestPayloadHash(itemInput), JSON.stringify({ ...receipt, id: work.legacy })])
  await tx.run(`INSERT INTO expert_folders (id, workspace_id, folder_id, owner_id, name, name_key)
    VALUES (CAST($1 AS BIGINT), 'workspace', $2, 'owner', '目录', '目录'), (5, 'second', $2, 'owner', '目录', '目录')`,
  [folder.id, folder.legacy])
  await tx.run(`INSERT INTO experts (id, workspace_id, owner_id, code, version, folder_id)
    VALUES (6, 'workspace', 'owner', 'history', $1, $2)`, [tx.engine === 'mysql' ? null : 1, folder.legacy])
  await tx.run(`INSERT INTO expert_revisions (workspace_id, expert_id, version, name, description,
    category, instruction, skill_ids, plugin_ids) VALUES ('workspace', 6, 1, '专家', '', '', '指令', $1, $1)`,
  [tx.engine === 'postgres' ? '{}' : '[]'])
  if (tx.engine === 'mysql') await tx.run('UPDATE experts SET version = 1 WHERE id = 6')
  await tx.exec(`INSERT INTO expert_shares (workspace_id, expert_id, user_id) VALUES ('workspace', 6, 'owner')`)
  await tx.run(`INSERT INTO market_sources (workspace_id, source_code, kind, source_type, name, name_key, git_provider,
      repo_url, default_branch, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ('workspace', 'repo', 'skill', 'repository', 'Repo', 'repo', 'github', 'https://github.com/demo/catalog',
      'main', $1, $1, 'owner', 'owner')`, [observed])
  await tx.run(`INSERT INTO market_items (id, workspace_id, item_id, source_code, kind, title, summary, tags,
    repo_path, status, published_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES (CAST($1 AS BIGINT), 'workspace', $2, 'repo', 'skill', 'Card', '', $3, 'demo',
      'published', $4, $4, $4, 'owner', 'owner')`, [card.id, card.legacy, tx.engine === 'postgres' ? '{}' : '[]', observed])
  await tx.run(`INSERT INTO repository_skill_snapshots (workspace_id, item_id, commit_sha, source_code, source_name,
    name, summary, sources, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ('workspace', $1, $2, 'repo', 'Repo', 'Demo', '', '{}', $3, $3, 'owner', 'owner')`, [card.legacy, commit, observed])
  await tx.run(`INSERT INTO managed_skill_installations (workspace_id, scope_type, user_id, repository_item_id, source, source_commit,
    installed_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ('workspace', 'user', 'owner', $1, 'repository', $2, $3, $3, $3, 'owner', 'owner')`, [card.legacy, commit, observed])
  const gitKey = 'repo_' + card.legacy.toLowerCase()
  await tx.run(`INSERT INTO skill_install_git_operations (workspace_id, owner_user_id, scope_type, scope_id, skill_key, kind,
    source, source_commit, target_path, payload, next_attempt_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES ('workspace', 'owner', 'user', 'owner', $1, 'install', 'repository', $2, $3, '{}', $4, $4, $4, 'owner', 'owner')`,
  [gitKey, commit, `workspaces/workspace/users/owner/${gitKey}`, observed])
}

function interruptedSwap(db: Database): Database {
  return { ...db, transaction: use => db.transaction(tx => use({
    ...tx,
    async exec(sql) {
      await tx.exec(sql)
      if (sql.startsWith('RENAME TABLE') && sql.includes('"market_items" TO')) throw new Error('Interrupted after v66 table swap')
    },
  })) }
}

test.each(engines)('migrates populated %s v65 tables and keeps physical foreign keys and old aliases', async engine => {
  const db = await open(engine)
  await db.transaction(seed)
  if (engine === 'mysql') {
    await expect(initialize(interruptedSwap(db), engine)).rejects.toThrow('Interrupted after v66 table swap')
    expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 65 }])
  }
  const migrationDb = engine === 'postgres' ? { ...db, transaction: ((use) => db.transaction(async tx => {
    await tx.exec("SET LOCAL TIME ZONE 'Asia/Shanghai'")
    return use(tx)
  })) as Database['transaction'] } : db
  await initialize(migrationDb, engine)
  await initialize(db, engine)
  await db.transaction(async tx => {
    expect(await tx.rows('SELECT version FROM schema_migrations')).toEqual([{ version: 66 }])
    expect(await tx.rows('SELECT legacy_id, work_item_id FROM home_work_item_legacy_ids'))
      .toEqual([{ legacy_id: work.legacy.toLowerCase(), work_item_id: work.id }])
    expect(await tx.rows(`SELECT result FROM idempotency_requests WHERE operation = 'create-work-item'`))
      .toEqual([{ result: receipt }])
    expect(await tx.rows(`SELECT workspace_id, legacy_id, folder_id FROM expert_folder_legacy_ids ORDER BY workspace_id`))
      .toEqual([{ workspace_id: 'second', legacy_id: folder.legacy.toLowerCase(), folder_id: 5 },
        { workspace_id: 'workspace', legacy_id: folder.legacy.toLowerCase(), folder_id: folder.id }])
    expect(await tx.rows('SELECT folder_id, version FROM experts WHERE id = 6')).toEqual([{ folder_id: folder.id, version: 1 }])
    expect(await tx.rows('SELECT expert_id FROM expert_shares')).toEqual([{ expert_id: 6 }])
    expect(await tx.rows('SELECT legacy_id, item_id FROM market_item_legacy_ids'))
      .toEqual([{ legacy_id: card.legacy.toLowerCase(), item_id: card.id }])
    expect(await tx.rows('SELECT item_id, created_at FROM repository_skill_snapshots')).toEqual([{ item_id: card.id, created_at: observed }])
    expect(await tx.rows("SELECT repository_item_id, installed_at FROM managed_skill_installations WHERE source = 'repository'"))
      .toEqual([{ repository_item_id: card.id, installed_at: observed }])
    expect(await tx.rows('SELECT created_at, updated_at FROM home_work_items')).toEqual([{ created_at: observed, updated_at: observed }])
    expect(await tx.rows('SELECT skill_key, status, next_attempt_at FROM skill_install_git_operations'))
      .toEqual([{ skill_key: 'repo_' + card.legacy.toLowerCase(), status: 'pending', next_attempt_at: observed }])
  })
  const home = new HomeWorkItemQueries(auditDatabase(db))
  const actor = { workspaceId: 'workspace', userId: 'owner' }
  expect(await home.create(actor, itemInput, 'create-work')).toEqual(receipt)
  expect(await home.complete(actor, work.legacy, '已核对')).toMatchObject({ id: work.id, completionNote: '已核对' })
  const market = new MarketQueries(auditDatabase(db))
  expect(await market.item(actor, card.legacy)).toMatchObject({ id: card.id, title: 'Card', publishedAt: observed.toISOString() })
  expect(await market.items(actor, { kind: 'skill', limit: 2 })).toMatchObject({ items: [{ id: card.id }] })
  expect(await market.skillInstallations.list(actor, 'user')).toMatchObject([{ itemId: card.id, commit }])
  await expect(db.transaction(tx => tx.run('UPDATE experts SET folder_id = 5 WHERE id = 6'))).rejects.toMatchObject({ code: '23503' })
  await expect(db.transaction(tx => tx.run("UPDATE managed_skill_installations SET repository_item_id = 10 WHERE source = 'repository'")))
    .rejects.toMatchObject({ code: '23503' })
})
