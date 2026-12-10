import { isBuiltin } from 'node:module'
import { expect, test } from 'vitest'
import { schemaStatementsV49 } from '../schema/index.mjs'
import { initializeLegacySchemaToV59 as initialize } from '../src/adapters/persistence/initialize.js'
import { mergeSkillMarketItems } from '../src/adapters/persistence/migrate-skill-market-items.js'
import { renameManagedSkillTables } from '../src/adapters/persistence/migrate-managed-skill-table-names.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'
import type { Transaction } from '../src/adapters/persistence/database.js'

const engines = [
  { engine: 'postgres', open: openPgliteConnection },
  ...(isBuiltin('node:sqlite') ? [{ engine: 'sqlite', open: () => openSqliteConnection(':memory:') } as const] : []),
] as const

const tables = [
  ['managed_skill_versions', 'managed_skill_installable_versions'],
  ['managed_skill_releases', 'managed_skill_market_publications'],
  ['managed_skill_listings', 'managed_skill_market_listing_states'],
] as const

async function seedMarketHistory(tx: Transaction) {
  const date = new Date('2026-03-01T02:03:04.123Z')
  const audit = 'created_at, updated_at, created_by_user_id, updated_by_user_id'
  const stamp = "$1::timestamptz, $1::timestamptz, 'original', 'editor'"
  await tx.run("INSERT INTO workspaces (workspace_id) VALUES ('ws')")
  await tx.run("INSERT INTO users (user_id, display_name) VALUES ('user', 'User')")
  await tx.run("INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('ws', 'user')")
  await tx.run(`INSERT INTO managed_skill_spaces (workspace_id, user_id, user_path, ${audit})
    VALUES ('ws', 'user', 'skills/ws/User', ${stamp})`, [date])
  await tx.run(`INSERT INTO managed_skills (workspace_id, skill_id, owner_user_id, name, summary, ${audit})
    VALUES ('ws', 'example', 'user', 'Example', 'Summary', ${stamp})`, [date])
  for (const number of [1, 2]) {
    const sha = String(number).repeat(40)
    await tx.run(`INSERT INTO managed_skill_versions (id, skill_id, version_number, draft_commit, name, summary,
      scenario, trial_result, confirmed_by, confirmed_at, first_installed_at, ${audit})
      VALUES ($2, 'example', $3, $4, 'Example', 'Summary', 'Local run', 'Passed', 'user', $1::timestamptz, $1::timestamptz, ${stamp})`,
    [date, 70 + number, number, sha])
    await tx.run(`INSERT INTO managed_skill_releases (id, skill_id, request_id, version_number, market_commit, category_id,
      category, category_key, published_at, ${audit})
      VALUES ($2, 'example', $3, $4, $5, 'office', '办公', '办公', $1::timestamptz, ${stamp})`,
    [date, 80 + number, 'r' + number, number, sha])
  }
  await tx.run(`INSERT INTO managed_skill_listings (id, workspace_id, skill_id, request_id, enabled, published_at, ${audit})
    VALUES (91, 'ws', 'example', 'r2', false, $1::timestamptz, ${stamp})`, [date])
  await tx.run(`INSERT INTO managed_skill_installations (workspace_id, scope_type, user_id, skill_id, version_number,
    source, release_request_id, source_commit, installed_at, ${audit})
    VALUES ('ws', 'user', 'user', 'example', 1, 'market', 'r1', $2, $1::timestamptz, ${stamp})`, [date, '1'.repeat(40)])
}

test.for(engines)('v49 preserves complete skill history, current listing and pinned installations ($engine)', async ({ engine, open }, t) => {
  const db = await open()
  t.onTestFinished(() => db.close())
  await db.transaction(async tx => {
    for (const sql of schemaStatementsV49(engine)) await tx.exec(sql)
    await seedMarketHistory(tx)
  })
  const snapshot = (table: string) => db.transaction(tx => tx.rows(`SELECT * FROM ${table} ORDER BY id`))
  const before = await Promise.all(tables.map(([old]) => snapshot(old)))
  const installed = await snapshot('managed_skill_installations')
  await initialize(db, engine)
  await initialize(db, engine)
  for (const [index, [old, current]] of tables.slice(0, 2).entries()) {
    expect(await snapshot(current)).toEqual(before[index])
    await expect(snapshot(old)).rejects.toThrow()
  }
  await expect(snapshot('managed_skill_market_listing_states')).rejects.toThrow()
  const [card] = await snapshot('market_items')
  expect(card).toMatchObject({ workspace_id: 'ws', source_type: 'official', kind: 'skill', skill_id: 'example',
    request_id: 'r2', status: 'unlisted', title: 'Example', category: '办公', author_name: 'User', tags: [],
    repo_path: null, repo_path_type: null, created_by_user_id: 'original', updated_by_user_id: 'editor',
    published_at: before[2]![0]!.published_at, updated_at: before[2]![0]!.updated_at })
  expect(await snapshot('managed_skill_installations')).toEqual(installed)
  expect(await db.transaction(tx => tx.rows(`SELECT installed.id AS installed_release, current_release.id AS listing_release,
    v.version_number FROM managed_skill_installations i JOIN managed_skill_market_publications installed
      ON (i.skill_id, i.release_request_id) = (installed.skill_id, installed.request_id)
    JOIN market_items l ON i.skill_id = l.skill_id
    JOIN managed_skill_market_publications current_release ON (l.skill_id,l.request_id) = (current_release.skill_id,current_release.request_id)
    JOIN managed_skill_installable_versions v ON (v.skill_id,v.version_number) = (i.skill_id,i.version_number)`)))
    .toEqual([{ installed_release: 81, listing_release: 82, version_number: 1 }])
  await expect(db.transaction(tx => tx.run("DELETE FROM managed_skill_market_publications WHERE request_id = 'r1'"))).rejects.toThrow()
  await expect(db.transaction(tx => tx.run("DELETE FROM managed_skill_market_publications WHERE request_id = 'r2'"))).rejects.toThrow()
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
})

test('MySQL renames pending tables together and can resume after committed DDL', async () => {
  const commands: string[] = []
  const tx: Transaction = {
    async exec(sql) { commands.push(sql) },
    async run() { throw new Error('Unexpected DML') },
    async rows() { throw new Error('Unexpected query') },
  }
  const currentTables = new Set<string>(tables.map(([, current]) => current))
  const mixedTables = new Set([tables[0][1], tables[1][0], tables[2][0]])
  await renameManagedSkillTables(tx, 'mysql', mixedTables)
  expect(commands).toEqual(['RENAME TABLE managed_skill_releases TO managed_skill_market_publications, ' +
    'managed_skill_listings TO managed_skill_market_listing_states'])
  await renameManagedSkillTables(tx, 'mysql', currentTables)
  expect(commands).toHaveLength(1)

  const ambiguous = new Set([...currentTables, tables[1][0]])
  await expect(renameManagedSkillTables(tx, 'mysql', ambiguous)).rejects.toThrow(/managed_skill_releases/)
  expect(commands).toHaveLength(1)
})

test('MySQL freezes the old listing table once and resumes each committed market cutover checkpoint', async () => {
  const live = 'managed_skill_market_listing_states'
  const frozen = 'skill_market_listings_v50_backup'
  const rename = `RENAME TABLE ${live} TO ${frozen}`
  const drop = `DROP TABLE ${frozen}`
  const commands: string[] = []
  let hasOldKey = false
  const tx: Transaction = {
    async exec(sql) { commands.push(sql) },
    async run() { throw new Error('Unexpected DML for empty legacy table') },
    async rows<T>(sql: string) {
      const exists = sql.includes('information_schema.statistics') || (hasOldKey && sql.includes('information_schema.table_constraints'))
      return (exists ? [{ present: 1 }] : []) as T[]
    },
  }
  const fields = (...names: string[]) => [
    { table_name: 'market_items', column_name: 'source_type' },
    ...names.map(table_name => ({ table_name, column_name: 'id' })),
  ]
  hasOldKey = true
  await mergeSkillMarketItems(tx, 'mysql', fields(live).filter(field => field.column_name !== 'source_type'))
  const [alter, dropOldKey] = commands
  expect(alter).toContain('ADD CONSTRAINT market_items_typed_source_fkey')
  expect(alter).not.toContain('DROP FOREIGN KEY')
  expect(dropOldKey).toBe('ALTER TABLE market_items DROP FOREIGN KEY market_items_source_fkey')
  commands.length = 0
  await mergeSkillMarketItems(tx, 'mysql', fields(live))
  expect(commands).toEqual([dropOldKey, rename, 'START TRANSACTION', drop])
  commands.length = 0
  hasOldKey = false
  await mergeSkillMarketItems(tx, 'mysql', fields(live))
  expect(commands).toEqual([rename, 'START TRANSACTION', drop])
  commands.length = 0
  await mergeSkillMarketItems(tx, 'mysql', fields(frozen))
  expect(commands).toEqual(['START TRANSACTION', drop])
  commands.length = 0
  await mergeSkillMarketItems(tx, 'mysql', fields())
  expect(commands).toEqual([])
  await expect(mergeSkillMarketItems(tx, 'mysql', fields(live, frozen))).rejects.toThrow(/ambiguous/i)
  expect(commands).toEqual([])
})
