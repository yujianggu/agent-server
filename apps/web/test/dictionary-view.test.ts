import { describe, expect, it } from 'vitest'
import { dictionaryRows } from '../src/features/admin/dictionary-view'

const entries = [
  { code: 'other', name: '其他', parentCode: null, sortOrder: 2, enabled: true, valueJson: null },
  { code: 'region', name: '区域', parentCode: null, sortOrder: 1, enabled: true, valueJson: null },
  { code: 'east', name: '华东', parentCode: 'region', sortOrder: 2, enabled: true, valueJson: null },
  { code: 'north', name: '华北', parentCode: 'region', sortOrder: 1, enabled: true, valueJson: null },
]

describe('data dictionary display rows', () => {
  it('orders entries within each level without changing the source entries', () => {
    expect(dictionaryRows(entries, new Set(), '').map(({ entry }) => entry.code)).toEqual(['region', 'north', 'east', 'other'])
    expect(entries.map(({ code }) => code)).toEqual(['other', 'region', 'east', 'north'])
  })

  it('retains a matching child’s parent even when that parent is collapsed', () => {
    const collapsed = new Set(['region'])
    expect(dictionaryRows(entries, collapsed, '').map(({ entry }) => entry.code)).toEqual(['region', 'other'])
    expect(dictionaryRows(entries, collapsed, ' EAST ').map(({ entry }) => entry.code)).toEqual(['region', 'east'])
    expect(dictionaryRows(entries, collapsed, '区域').map(({ entry }) => entry.code)).toEqual(['region', 'north', 'east'])
  })
})
