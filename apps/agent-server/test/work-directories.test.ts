import { expect, test } from 'vitest'
import { schemaStatementsV52, schemaStatementsV53, schemaStatementsV59 } from '../schema/index.mjs'
import { DataDictionaryRepository } from '../src/adapters/persistence/data-dictionaries.js'
import { auditDatabase } from '../src/adapters/persistence/audit-transaction.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { initialize, initializeLegacySchemaToV59 } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'
import { WorkDirectoryRepository } from '../src/adapters/persistence/work-directories.js'

const type = 'sys_server_dir_type'
const skill = 'skill_repo_dir'
const plugin = 'plugin_repo_dir'
const projectRoot = 'project-root-dir'
const inUse = { code: 'DICTIONARY_VALUE_IN_USE' }

for (const engine of ['pglite', 'sqlite'] as const) {
  test('resolves work directories by enabled dictionary codes and guards references on ' + engine, async t => {
    const db = await openDatabase({ databaseUrl: engine === 'sqlite' ? 'sqlite::memory:' : undefined })
    t.onTestFinished(() => db.close())
    const dirs = new WorkDirectoryRepository(db)
    const dict = new DataDictionaryRepository(db)
    expect(await dirs.list()).toEqual({ items: [], types: [
      { code: skill, name: 'skill仓库目录' }, { code: plugin, name: 'plugin仓库目录' },
      { code: projectRoot, name: '项目根目录' },
    ] })
    await dict.create({ code: 'other', name: '其它', structure: 'flat' })
    await dict.addValue('other', { code: 'elsewhere', name: '其它' })
    await expect(dirs.create('elsewhere', 'abc')).rejects.toMatchObject({ code: 'WORK_DIRECTORY_TYPE_INVALID' })
    await dict.addValue(type, { code: '__proto__', name: '新目录' })
    const first = await dirs.create(skill, 'same')
    const second = await dirs.create(skill, 'same')
    expect(first.id).toMatch(/^[1-9][0-9]*$/)
    expect(second.id).not.toEqual(first.id)
    await dirs.update(second.id, skill, 'other')
    expect(await dirs.configured()).toEqual({ [skill]: 'other' })
    // At equal millisecond timestamps the higher numeric ID wins.
    await db.transaction(tx => tx.run('UPDATE server_work_directories SET directory_path = directory_path'))
    expect(await dirs.configured()).toEqual({ [skill]: 'other' })
    // Move the earlier ID forward in time, then ensure editing its sibling's type restores it as the sole root.
    await db.transaction(tx => tx.run('UPDATE server_work_directories SET directory_path = $1 WHERE id = $2', ['first-latest', first.id]))
    const ordered = await db.transaction(tx => tx.rows<{id: string | number}>('SELECT id FROM server_work_directories ORDER BY updated_at DESC, id DESC'))
    expect((await dirs.configured())[skill]).toBe(String(ordered[0]!.id) === first.id ? 'first-latest' : 'other')
    await dirs.update(first.id, skill, 'same')
    await dict.updateValue(type, skill, { name: '新名称' })
    expect(await dirs.get(first.id)).toEqual({ id: first.id, dirTypeCode: skill, name: '新名称', directoryPath: 'same' })
    await expect(dirs.update(second.id, 'elsewhere', 'bad')).rejects.toMatchObject({ code: 'WORK_DIRECTORY_TYPE_INVALID' })
    await dirs.update(second.id, '__proto__', 'relative/new')
    expect(await dirs.get(second.id)).toMatchObject({ dirTypeCode: '__proto__', directoryPath: 'relative/new' })
    expect(await dirs.configured()).toEqual(Object.fromEntries([[skill, 'same'], ['__proto__', 'relative/new']]))
    await expect(dict.deleteType(type)).rejects.toMatchObject(inUse)
    await expect(dict.update(type, { enabled: false })).rejects.toMatchObject(inUse)
    await expect(dict.deleteValue(type, skill)).rejects.toMatchObject(inUse)
    await expect(dict.updateValue(type, skill, { enabled: false })).rejects.toMatchObject(inUse)
    await dirs.remove(first.id)
    await expect(dirs.get(first.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(dirs.update(first.id, plugin, 'missing')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(dirs.remove(first.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await dict.updateValue(type, skill, { enabled: false })
    await expect(dirs.create(skill, 'disabled')).rejects.toMatchObject({ code: 'WORK_DIRECTORY_TYPE_INVALID' })
    // Stale records in an externally modified dictionary can still be displayed and removed.
    await db.transaction(tx => tx.run('UPDATE data_dictionary_values SET enabled = FALSE WHERE code = $1', ['__proto__']))
    expect((await dirs.list()).items.map(row => row.id)).toEqual([second.id])
    expect((await dirs.list()).types).toEqual([
      { code: plugin, name: 'plugin仓库目录' }, { code: projectRoot, name: '项目根目录' },
    ])
    await dirs.remove(second.id)
    const recreated = await dirs.create(plugin, 'directory')
    expect(recreated.id).not.toEqual(second.id)
  })
}

for (const engine of ['postgres', 'sqlite'] as const) {
  test('preserves distinct record IDs above the safe integer limit on ' + engine, async t => {
    const raw = engine === 'postgres' ? await openPgliteConnection() : await openSqliteConnection(':memory:')
    t.onTestFinished(() => raw.close())
    await initialize(raw, engine)
    const dirs = new WorkDirectoryRepository(auditDatabase(raw))
    const sample = await dirs.create(skill, 'sample')
    const firstId = '9007199254740992'
    const secondId = '9007199254740993'
    await raw.transaction(async tx => {
      if (engine === 'postgres') await tx.exec("SELECT setval(pg_get_serial_sequence('server_work_directories', 'id'), 9007199254740991)")
      else await tx.exec("UPDATE sqlite_sequence SET seq = 9007199254740991 WHERE name = 'server_work_directories'")
    })
    expect((await dirs.create(skill, 'a')).id).toBe(firstId)
    expect((await dirs.create(skill, 'b')).id).toBe(secondId)
    expect((await dirs.list()).items.map(i => i.id)).toEqual([secondId, firstId, sample.id])
    await dirs.update(firstId, plugin, 'c')
    await dirs.remove(secondId)
    expect((await dirs.get(firstId)).directoryPath).toBe('c')
    await expect(dirs.get(secondId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
}

test('v52 upgrade preserves existing dictionary values and seeds only once', async t => {
  const db = await openSqliteConnection(':memory:')
  t.onTestFinished(() => db.close())
  await db.transaction(tx => tx.exec(schemaStatementsV52('sqlite').join('\n')))
  const dict = new DataDictionaryRepository(auditDatabase(db))
  await dict.create({ code: type, name: '自定义目录', structure: 'flat' })
  await dict.addValue(type, { code: skill, name: '自定义技能', sortOrder: 5, enabled: false })
  await initializeLegacySchemaToV59(db, 'sqlite')
  expect((await dict.detail(type)).values).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: skill, name: '自定义技能', enabled: false }),
    expect.objectContaining({ code: plugin }),
    expect.objectContaining({ code: projectRoot, name: '项目根目录' }),
  ]))
  await dict.deleteValue(type, plugin)
  await dict.deleteValue(type, projectRoot)
  await initializeLegacySchemaToV59(db, 'sqlite')
  expect((await dict.detail(type)).values.map(v => v.code)).toEqual([skill])
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
})

for (const engine of ['postgres', 'sqlite'] as const) {
  test('v58 upgrade adds only the project root type and preserves existing customization on ' + engine, async t => {
    const raw = engine === 'postgres' ? await openPgliteConnection() : await openSqliteConnection(':memory:')
    t.onTestFinished(() => raw.close())
    await raw.transaction(tx => tx.exec(schemaStatementsV59(engine).join('\n')))
    const db = auditDatabase(raw)
    const dirs = new WorkDirectoryRepository(db)
    const dict = new DataDictionaryRepository(db)
    await raw.transaction(async tx => {
      await tx.run(`DELETE FROM data_dictionary_values WHERE code = $1`, [projectRoot])
      await tx.run('UPDATE schema_migrations SET version = 58')
    })
    await initializeLegacySchemaToV59(raw, engine)
    expect((await dirs.list()).types).toContainEqual({ code: projectRoot, name: '项目根目录' })
    expect(await dirs.configured()).toEqual({})

    await dict.updateValue(type, projectRoot, { name: '已有项目存储' })
    const existing = await dirs.create(projectRoot, '/srv/projects')
    await raw.transaction(tx => tx.run('UPDATE schema_migrations SET version = 58'))
    await initializeLegacySchemaToV59(raw, engine)
    expect((await dirs.list()).types).toContainEqual({ code: projectRoot, name: '已有项目存储' })
    expect(await dirs.get(existing.id)).toEqual(existing)
    expect(await dirs.configured()).toEqual({ [projectRoot]: '/srv/projects' })
    expect(await raw.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
  })
}

test('preserves configured children when deleting or disabling a directory category', async t => {
  const db = await openDatabase({ databaseUrl: 'sqlite::memory:' })
  t.onTestFinished(() => db.close())
  const dirs = new WorkDirectoryRepository(db)
  const dict = new DataDictionaryRepository(db)
  await dict.deleteType(type)
  await dict.create({ code: type, name: '目录', structure: 'two_level' })
  await dict.addValue(type, { code: 'repositories', name: '仓库' })
  await dict.addValue(type, { code: skill, name: '技能', parentCode: 'repositories' })
  const saved = await dirs.create(skill, '/srv/skills')
  await expect(dict.updateValue(type, 'repositories', { enabled: false })).rejects.toMatchObject(inUse)
  await expect(dict.deleteValue(type, 'repositories')).rejects.toMatchObject(inUse)
  const document = await dict.export(type)
  const disabled = { ...document, type: { ...document.type, values: document.type.values.map(value =>
    value.code === 'repositories' ? { ...value, enabled: false } : value) } }
  await expect(dict.previewImport(disabled)).rejects.toMatchObject(inUse)
  expect((await dirs.list()).items).toContainEqual({ id: saved.id, dirTypeCode: skill, name: '技能', directoryPath: '/srv/skills' })
})

for (const engine of ['postgres', 'sqlite'] as const) {
  for (const version of [53, 54, 55]) {
    test('preserves v' + version + ' configuration and audit data on ' + engine, async t => {
      const db = engine === 'postgres' ? await openPgliteConnection() : await openSqliteConnection(':memory:')
      t.onTestFinished(() => db.close())
      await db.transaction(tx => tx.exec(schemaStatementsV53(engine).join('\n')))
      if (version === 54) {
        await db.transaction(async tx => {
          await tx.exec('ALTER TABLE server_work_directories ADD COLUMN write_token ' + (engine === 'postgres' ? 'UUID' : 'TEXT'))
          await tx.exec('UPDATE schema_migrations SET version = 54')
        })
      }
      if (version === 55) await db.transaction(tx => tx.exec('UPDATE schema_migrations SET version = 55'))
      const audited = auditDatabase(db)
      await audited.transaction(tx => tx.run('INSERT INTO server_work_directories (dir_type_code, directory_path) VALUES ($1, $2)', [skill, '/old']))
      if (version === 54) await db.transaction(tx => tx.run('UPDATE server_work_directories SET write_token = $1',
        ['7f30ec75-e881-42ef-9397-0fd4d388825b']))
      const readData = () => db.transaction(tx => tx.rows(`SELECT id, dir_type_code, directory_path, created_at, updated_at,
        created_by_user_id, updated_by_user_id FROM server_work_directories`))
      const before = await readData()
      await initializeLegacySchemaToV59(db, engine)
      await initializeLegacySchemaToV59(db, engine)
      expect(await readData()).toEqual(before)
      await expect(db.transaction(tx => tx.rows('SELECT write_token FROM server_work_directories'))).rejects.toThrow()
      const dirs = new WorkDirectoryRepository(audited)
      const initial = (await dirs.list()).items[0]!
      const duplicate = await dirs.create(skill, '/new')
      expect(duplicate.id).not.toBe(initial.id)
      expect(await dirs.configured()).toEqual({ [skill]: '/new' })
      await dirs.remove(duplicate.id)
      expect(await dirs.configured()).toEqual({ [skill]: '/old' })
      expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
    })
  }
}
