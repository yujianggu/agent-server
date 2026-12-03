import assert from 'node:assert/strict'
import { test } from 'vitest'
import { businessSystemDirectorySchema, businessSystemUrlSchema } from '../src/business-systems.js'

test('accepts complete HTTP and HTTPS entry links, including intranet hostnames', () => {
  for (const url of ['https://quality.example/inspection?q=team', 'http://quality:8080/home', 'HTTPS://quality.example/']) {
    assert.equal(businessSystemUrlSchema.parse(` ${url} `), url)
  }
})

test('rejects unsupported, incomplete and misleading links', () => {
  for (const url of ['javascript:alert(1)', 'data:text/html,hello', '//quality.example', 'https:quality.example', 'https:///quality.example', 'https://user@quality.example', 'https://quality.example/\npath', 'https://quality.example\\path', 'https://[bad]']) {
    assert.equal(businessSystemUrlSchema.safeParse(url).success, false, url)
  }
})

test('preserves stable text IDs and allows system details and address to be absent', () => {
  const input = { categories: [{ id: 'quality', name: '质量管理', systems: [{
    id: '巡检-01', name: '质量巡检', description: null, productOwnerName: null, technicalOwnerName: null, url: null,
  }] }] }
  assert.deepEqual(businessSystemDirectorySchema.parse(input), input)
  assert.equal(businessSystemDirectorySchema.safeParse({ categories: [{ id: '', name: '质量管理', systems: [] }] }).success, false)
})
