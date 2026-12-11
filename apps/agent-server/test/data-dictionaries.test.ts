import { expect, test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { DataDictionaryRepository } from '../src/adapters/persistence/data-dictionaries.js'
import { auditDatabase } from '../src/adapters/persistence/audit-transaction.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { withAuditUser } from '../src/audit-actor.js'

for (const engine of ['pglite', 'sqlite'] as const) {
  test('seeds market kinds once and preserves dictionary edits and deletion on restart on ' + engine, async t => {
    const raw = engine === 'sqlite' ? await openSqliteConnection(':memory:') : await openPgliteConnection()
    t.onTestFinished(() => raw.close())
    const restart = () => initialize(raw, engine === 'sqlite' ? 'sqlite' : 'postgres')
    await restart()
    const dictionary = new DataDictionaryRepository(auditDatabase(raw))
    expect((await dictionary.detail('market_kinds')).values.map(value => value.code)).toEqual(['skill', 'plugin'])
    await dictionary.updateValue('market_kinds', 'skill', { name: '技能目录', enabled: false })
    await dictionary.deleteValue('market_kinds', 'plugin')
    await restart()
    expect((await dictionary.detail('market_kinds')).values).toMatchObject([{ code: 'skill', name: '技能目录', enabled: false }])
    await dictionary.deleteType('market_kinds')
    await restart()
    await expect(dictionary.detail('market_kinds')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  test('keeps generic JSON, scoped hierarchies and audit data on ' + engine, async t => {
    const db = await openDatabase({ databaseUrl: engine === 'sqlite' ? 'sqlite::memory:' : undefined })
    t.onTestFinished(() => db.close())
    const dictionaries = new DataDictionaryRepository(db)
    const code = 'SKILL_SETTINGS'
    await withAuditUser('test-admin', () => dictionaries.create({ code, name: '技能设置', structure: 'two_level', icon: 'folder' }))
    await dictionaries.addValue(code, { code: 'root', name: '配置', valueJson: '选项' })
    await dictionaries.addValue(code, { code: 'leaf', name: '子项', parentCode: 'root', valueJson: false })
    await dictionaries.addValue(code, { code: 'object', name: '对象', valueJson: { label: '标签', flags: [true, 3, null] } })
    await expect(dictionaries.addValue(code, { code: 'third', name: '第三层', parentCode: 'leaf' }))
      .rejects.toMatchObject({ code: 'DICTIONARY_INVALID_PARENT' })
    await expect(dictionaries.addValue(code, { code: 'root', name: '重复' }))
      .rejects.toMatchObject({ code: 'DICTIONARY_CODE_TAKEN' })
    await dictionaries.create({ code: 'OTHER', name: '另一字典', structure: 'two_level' })
    await expect(db.transaction(async tx => {
      const [other] = await tx.rows<{ id: number }>('SELECT id FROM data_dictionary_types WHERE code = $1', ['OTHER'])
      const [parent] = await tx.rows<{ id: number }>('SELECT id FROM data_dictionary_values WHERE code = $1', ['root'])
      await tx.run('INSERT INTO data_dictionary_values (type_id, parent_id, code, name) VALUES ($1, $2, $3, $4)',
        [other!.id, parent!.id, 'cross_type', '跨字典'])
    })).rejects.toMatchObject({ code: '23503' })
    const detail = await dictionaries.detail(code)
    expect(detail.values.map(({ code, valueJson }) => [code, valueJson])).toEqual([
      ['object', { label: '标签', flags: [true, 3, null] }], ['root', '选项'], ['leaf', false],
    ])
    expect(await db.transaction(tx => tx.rows('SELECT created_by_user_id FROM data_dictionary_types WHERE code = $1', [code])))
      .toEqual([{ created_by_user_id: 'test-admin' }])

    await dictionaries.updateValue(code, 'root', { enabled: false })
    expect((await dictionaries.detail(code, true)).values.map(value => value.code)).toEqual(['object'])
    expect((await dictionaries.deleteValue(code, 'root')).values.map(value => value.code)).toEqual(['object'])
    await dictionaries.update(code, { enabled: false })
    await expect(dictionaries.detail(code, true)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect((await dictionaries.list()).items.find(item => item.code === code)).toMatchObject({ code, enabled: false, valueCount: 1 })

    await dictionaries.addValue(code, { code: 'child', name: '子项', parentCode: 'object' })
    await dictionaries.addValue('OTHER', { code: 'object', name: '保留' })
    const snapshot = await dictionaries.versionedDetail(code)
    await dictionaries.updateValue(code, 'child', { name: '并发修改' })
    await expect(dictionaries.deleteType(code, snapshot.revision)).rejects.toMatchObject({ code: 'DICTIONARY_DELETE_CHANGED' })
    const current = await dictionaries.versionedDetail(code)
    await expect(dictionaries.deleteType(code, current.revision)).resolves.toBe(code)
    await expect(dictionaries.detail(code)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(dictionaries.deleteType(code)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect((await dictionaries.detail('OTHER')).values).toMatchObject([{ code: 'object', name: '保留' }])
    expect(await db.transaction(tx => tx.rows(`
      SELECT v.code FROM data_dictionary_values v JOIN data_dictionary_types t ON t.id = v.type_id
      WHERE t.code IN ($1, $2) ORDER BY v.code
    `, [code, 'OTHER']))).toEqual([{ code: 'object' }])
    await expect(dictionaries.create({ code, name: '重新创建', structure: 'flat' })).resolves.toMatchObject({ values: [] })
  })
}

test('previews import changes, rejects stale previews and preserves retained row identity', async t => {
  const db = await openDatabase({})
  t.onTestFinished(() => db.close())
  const dictionaries = new DataDictionaryRepository(db)
  const code = 'TRANSFER'
  await dictionaries.create({ code, name: '导入', structure: 'two_level' })
  await dictionaries.addValue(code, { code: 'parent', name: '原父项' })
  await dictionaries.addValue(code, { code: 'child', name: '原子项', parentCode: 'parent' })
  const exported = await dictionaries.export(code)
  const original = exported.type.values.find(value => value.code === 'child')!
  const expectedChild = { ...original, parentCode: 'new_parent', valueJson: { extra: true } }
  const incoming = { ...exported, type: { ...exported.type, values: [
    expectedChild, { ...original, code: 'new_parent', name: '新父项', parentCode: null },
  ] } }
  const ids = () => db.transaction(tx => tx.rows('SELECT id FROM data_dictionary_values WHERE code = $1', ['child']))
  const before = await ids()
  const preview = await dictionaries.previewImport(incoming)
  expect(preview).toMatchObject({ code, added: 1, removed: 1, updated: 1 })
  await dictionaries.updateValue(code, 'child', { name: '并发修改' })
  await expect(dictionaries.confirmImport(incoming, preview.revision)).rejects.toMatchObject({ code: 'DICTIONARY_IMPORT_CHANGED' })
  const current = await dictionaries.previewImport(incoming)
  const result = await dictionaries.confirmImport(incoming, current.revision)
  expect(result.values).toContainEqual(expectedChild)
  expect(await ids()).toEqual(before)
})
