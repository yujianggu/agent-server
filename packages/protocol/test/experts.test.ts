import { describe, expect, it } from 'vitest'
import { expertFolderInputSchema, expertInputSchema, expertPinSchema, expertSchema, expertUpdateSchema } from '../src/index.js'

const base = { name: '质量工单专家', code: 'quality-tickets', instruction: '生成工单草稿' }

describe('expert configuration', () => {
  it('normalizes display text and code while preserving multiline instructions', () => {
    expect(expertInputSchema.parse({ ...base, name: ' 质量工单专家 ', code: ' Quality-Tickets ', instruction: '先核实现场。\n  再生成工单草稿。' }))
      .toEqual({ ...base, instruction: '先核实现场。\n  再生成工单草稿。' })
  })

  it('rejects malformed fields, duplicate bindings and changes to the code', () => {
    expect(expertInputSchema.safeParse({ ...base, instruction: ' \n ' }).success).toBe(false)
    expect(expertInputSchema.safeParse({ ...base, name: '工单\n专家' }).success).toBe(false)
    expect(expertInputSchema.safeParse({ ...base, instruction: '工单\0' }).success).toBe(false)
    expect(expertInputSchema.safeParse({ ...base, code: 'quality/work' }).success).toBe(false)
    expect(expertInputSchema.safeParse({ ...base, pluginIds: ['plugin@marketplace', 'plugin@marketplace'] }).success).toBe(false)
    expect(expertInputSchema.safeParse({ ...base, pluginIds: ['plugin@marketplace'] }).success).toBe(true)
    expect(expertUpdateSchema.safeParse({}).success).toBe(false)
    expect(expertUpdateSchema.safeParse({ code: 'new-code' }).success).toBe(false)
    expect(expertUpdateSchema.safeParse({ enabled: false, pluginIds: [], description: '' }).success).toBe(true)
  })

  it('validates folder names and preserves the defaults for earlier expert responses', () => {
    const id = 'a433c800-75c6-4dcd-921d-5315e562cb33'
    const earlier = { ...base, id, description: '', category: '质量安全', skillIds: [], pluginIds: [],
      enabled: true, builtin: false, canManage: true, version: 1 }
    expect(expertSchema.parse(earlier)).toEqual({ ...earlier, pinned: false, folderId: null })
    expect(expertFolderInputSchema.parse({ name: ' Cafe\u0301 ' })).toEqual({ name: 'Café' })
    expect(expertFolderInputSchema.safeParse({ name: '部门\n目录' }).success).toBe(false)
    expect(expertUpdateSchema.parse({ folderId: null })).toEqual({ folderId: null })
    expect(expertPinSchema.safeParse({ pinned: true, folderId: id }).success).toBe(false)
  })
})
