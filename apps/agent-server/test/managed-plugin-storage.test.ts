import { isBuiltin } from 'node:module'
import { expect, test } from 'vitest'
import { businessDashboardSchemaStatements, homeWorkItemSchemaStatements, managedPluginSchemaStatements, projectSkillSchemaStatements, schemaStatementsV41, schemaTablesV41 } from '../schema/index.mjs'
import { openDatabase, type Transaction } from '../src/adapters/persistence/database.js'
import { initializeLegacySchemaToV59 as initialize } from '../src/adapters/persistence/initialize.js'
import { Store } from '../src/adapters/persistence/index.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'

const author = { workspaceId: 'plugin-workspace', userId: 'plugin-author' }
const member = { workspaceId: author.workspaceId, userId: 'plugin-member' }
const outsider = { workspaceId: 'other-workspace', userId: member.userId }
const plugin = { id: 'weekly-review', name: '周报整理', summary: '整理工作周报。' }
const first = { commit: '1'.repeat(40), scenario: '整理工作记录', result: '生成周报', packageVersion: '1.0.0', packageDigest: 'a'.repeat(64) }
const second = { ...first, commit: '2'.repeat(40), packageVersion: '1.1.0', packageDigest: 'b'.repeat(64) }
const firstMarketCommit = '3'.repeat(40)
const secondMarketCommit = '4'.repeat(40)
const engines = [
  { engine: 'postgres', open: () => openPgliteConnection(), databaseUrl: undefined },
  ...(isBuiltin('node:sqlite') ? [{ engine: 'sqlite', open: () => openSqliteConnection(':memory:'), databaseUrl: 'sqlite::memory:' } as const] : []),
] as const

test.for(engines)('adds the plugin storage to schema v36 and preserves users ($engine)', async ({ engine, open }, t) => {
  const raw = await open()
  t.onTestFinished(() => raw.close())
  const pluginStatements = new Set([...managedPluginSchemaStatements(engine), ...homeWorkItemSchemaStatements(engine), ...businessDashboardSchemaStatements(engine), ...projectSkillSchemaStatements(engine)])
  await raw.transaction(tx => tx.exec(`
    ${schemaStatementsV41(engine).filter(sql => !pluginStatements.has(sql)).join('\n')}
    UPDATE schema_migrations SET version = 36;
    INSERT INTO users (user_id, display_name) VALUES ('existing-user', '原有用户');
  `))
  await initialize(raw, engine)
  await initialize(raw, engine)
  expect(await raw.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
  expect(await raw.transaction(tx => tx.rows('SELECT user_id FROM users WHERE user_id = $1', ['existing-user'])))
    .toEqual([{ user_id: 'existing-user' }])
  expect(await raw.transaction(tx => tx.rows('SELECT plugin_id FROM managed_plugins'))).toEqual([])
})

test('resumes a MySQL migration after plugin tables, indexes, and some foreign keys have committed', async () => {
  const statements = managedPluginSchemaStatements('mysql')
  const tables = new Set(schemaTablesV41.map(table => table.name).filter(name => !name.startsWith('managed_plugin') && name !== 'home_work_items' && name !== 'managed_project_skill_installations' && !name.startsWith('business_dashboard_')))
  const indexes = new Set<string>()
  const foreignKeys = new Set<string>()
  // This DDL simulator models v36–v41; v42 copies records and has separate migration tests.
  const reachedV41 = new Error('Completed historical MySQL migrations')
  let version = 36
  let interrupted = false
  let applied = 0
  const tx: Transaction = {
    async rows<T extends Record<string, unknown>>(sql: string) {
      if (version === 41) throw reachedV41
      const rows = sql.includes('GET_LOCK') ? [{ acquired: 1 }]
        : sql.includes('information_schema.columns') ? schemaTablesV41.filter(table => tables.has(table.name))
          .flatMap(table => table.columns.map(column => ({
            table_name: table.name, column_name: column.name, is_primary: Number(column.identity ?? false),
            generated_bigint: Number(column.identity ?? false), is_required: 1,
          })))
        : sql.includes('SELECT version') ? [{ version }]
        : sql.includes('information_schema.statistics') ? [...indexes].map(index_name => ({ index_name }))
        : sql.includes('information_schema.table_constraints') ? [...foreignKeys].map(constraint_name => ({ constraint_name }))
        : []
      return rows as unknown as T[]
    },
    async run(sql, values) {
      expect(sql).toMatch(/UPDATE schema_migrations/)
      version = Number(values?.[0])
      return 1
    },
    async exec(sql) {
      if (sql === 'ROLLBACK' || sql.includes('RELEASE_LOCK')) return
      if (version === 41) throw reachedV41
      if (!interrupted && sql === statements.at(-1)) {
        interrupted = true
        throw new Error('DDL interrupted')
      }
      const object = /(?:^CREATE TABLE|^CREATE INDEX|ADD CONSTRAINT) `([^`]+)`/.exec(sql)?.[1]
      expect(object).toBeDefined()
      const destination = sql.startsWith('CREATE TABLE') ? tables : sql.startsWith('CREATE INDEX') ? indexes : foreignKeys
      expect(destination.has(object!)).toBe(false)
      destination.add(object!)
      applied++
    },
  }
  const database = { transaction: <T>(run: (transaction: Transaction) => Promise<T>) => run(tx), async close() {} }
  await expect(initialize(database, 'mysql')).rejects.toThrow('DDL interrupted')
  expect(version).toBe(36)
  expect(applied).toBe(statements.length - 1)
  await expect(initialize(database, 'mysql')).rejects.toBe(reachedV41)
  expect(version).toBe(41)
  expect(applied).toBe(statements.length + homeWorkItemSchemaStatements('mysql').length + businessDashboardSchemaStatements('mysql').length + projectSkillSchemaStatements('mysql').length)
})

test.for(engines)('scopes plugin identities, version metadata and installations on $engine', async ({ databaseUrl }, t) => {
  const database = await openDatabase({ databaseUrl })
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  const skills = new ManagedSkillRepository(database)
  const plugins = new ManagedPluginRepository(database)
  for (const actor of [author, member, outsider]) await store.ensureLocalActor(actor)
  const skill = await skills.create(author, plugin)
  const owned = await plugins.create(author, plugin)
  expect(owned).toMatchObject({
    id: plugin.id, draftBranch: skill.draftBranch, draftPath: skill.draftPath.replace(/^skills\//, 'plugins/'),
    marketPath: `plugins/${author.workspaceId}/${plugin.id}`,
  })
  expect(owned.legacyDraftPath).toBeUndefined()
  await expect(plugins.create(outsider, plugin)).rejects.toMatchObject({ code: 'PLUGIN_ID_TAKEN' })
  await expect(plugins.owned(member, plugin.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(plugins.install(member, plugin.id, { source: 'mine', version: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' })

  const v1 = await plugins.createVersion(author, plugin.id, first)
  expect(v1).toMatchObject({ version: 1, packageVersion: first.packageVersion, packageDigest: first.packageDigest })
  expect(await plugins.createVersion(author, plugin.id, first)).toEqual(v1)
  await expect(plugins.createVersion(author, plugin.id, { ...second, packageVersion: first.packageVersion }))
    .rejects.toMatchObject({ code: 'PLUGIN_PACKAGE_VERSION_TAKEN' })
  const v2 = await plugins.createVersion(author, plugin.id, second)
  expect(v2.version).toBe(2)
  expect(await plugins.createVersion(author, plugin.id, first)).toEqual(v1)
  expect(await plugins.versions(author, plugin.id)).toEqual([v2, v1])
  expect(await skills.versions(author, plugin.id)).toEqual([])

  const release1 = { version: 1, category: '生产力', requestId: 'release-1' }
  const publish = await plugins.publish(author, plugin.id, release1, async () => firstMarketCommit)
  expect(publish).toMatchObject({ packageVersion: first.packageVersion, packageDigest: first.packageDigest })
  expect(await plugins.publish(author, plugin.id, release1, async () => { throw new Error('duplicate mirror') })).toEqual(publish)
  await expect(plugins.market(outsider, plugin.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await plugins.catalog(member, { limit: 10 })).toMatchObject({ items: [{ publication: publish }] })
  const installed = await plugins.install(member, plugin.id, { source: 'market', version: 1 })
  expect(installed).toMatchObject({ commit: firstMarketCommit, packageVersion: first.packageVersion, packageDigest: first.packageDigest })
  expect(await plugins.installation(outsider, plugin.id)).toBeNull()

  const release2 = { ...release1, version: 2, requestId: 'release-2' }
  await expect(plugins.publish(author, plugin.id, release2, async () => { throw new Error('mirror failed') })).rejects.toThrow('mirror failed')
  expect((await plugins.market(member, plugin.id)).publication).toEqual(publish)
  await plugins.publish(author, plugin.id, release2, async () => secondMarketCommit)
  expect(await plugins.installation(member, plugin.id)).toEqual(installed)
  await expect(plugins.install(member, plugin.id, { source: 'market', version: 1 }))
    .rejects.toMatchObject({ code: 'PLUGIN_VERSION_CHANGED' })
  await plugins.unlist(author, plugin.id)
  await expect(plugins.install(member, plugin.id, { source: 'market', version: 2 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await plugins.installation(member, plugin.id)).toEqual(installed)
  await plugins.uninstall(member, plugin.id)
  expect(await plugins.installations(member)).toEqual([])
})
