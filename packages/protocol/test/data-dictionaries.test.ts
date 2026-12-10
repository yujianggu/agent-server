import { expect, test } from 'vitest'
import { createDataDictionarySchema, createDataDictionaryValueSchema, dataDictionaryDocumentSchema } from '../src/data-dictionaries.js'

test('uses stable identifiers and a generic JSON payload without a dictionary kind', () => {
  expect(createDataDictionarySchema.safeParse({ code: 'APP_CONFIG', name: '系统配置', structure: 'flat' }).success).toBe(true)
  expect(createDataDictionarySchema.safeParse({ code: 'APP.CONFIG', name: '系统配置', structure: 'flat' }).success).toBe(false)
  expect(createDataDictionarySchema.safeParse({ code: 'OPTIONS', name: '选项', structure: 'flat', kind: 'options' }).success).toBe(false)
  for (const valueJson of [false, 24, '文本', null, [1, '选项'], { required: true }]) {
    expect(createDataDictionaryValueSchema.parse({ code: 'value', name: '值', valueJson }).valueJson).toEqual(valueJson)
  }
})

test('rejects excessively nested dictionary data and invalid import hierarchies', () => {
  const type = { code: 'APP_CONFIG', name: '系统配置', structure: 'two_level', enabled: true, description: null, icon: null }
  const value = { code: 'root', name: '根节点', enabled: true, parentCode: null, sortOrder: 0, valueJson: null }
  expect(dataDictionaryDocumentSchema.safeParse({ schemaVersion: 1, type: { ...type,
    values: [value, { ...value, code: 'child', parentCode: 'root' }, { ...value, code: 'grandchild', parentCode: 'child' }],
  } }).success).toBe(false)
  let valueJson: unknown = 'text'
  for (let level = 0; level < 50; level++) valueJson = [valueJson]
  expect(createDataDictionaryValueSchema.safeParse({ ...value, valueJson }).success).toBe(false)
})
