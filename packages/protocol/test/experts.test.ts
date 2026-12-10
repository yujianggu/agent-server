import { describe, expect, it } from 'vitest'
import {
  continueSchema, expertFolderInputSchema, expertFolderSchema, expertInputSchema, expertPinSchema, expertSchema,
  expertUpdateSchema, newConversationSchema,
} from '../src/index.js'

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
    const id = '9223372036854775807'
    const earlier = { ...base, id, description: '', category: '质量安全', skillIds: [], pluginIds: [],
      enabled: true, builtin: false, canManage: true, version: 1 }
    expect(expertSchema.parse(earlier)).toEqual({ ...earlier, icon: 'graduation-cap', pinned: false, folderId: null })
    expect(expertFolderInputSchema.parse({ name: ' Cafe\u0301 ' })).toEqual({ name: 'Café' })
    expect(expertFolderInputSchema.safeParse({ name: '部门\n目录' }).success).toBe(false)
    expect(expertUpdateSchema.parse({ folderId: null })).toEqual({ folderId: null })
    expect(expertPinSchema.safeParse({ pinned: true, folderId: id }).success).toBe(false)
  })

  it('uses exact positive bigint strings for chat expert selection', () => {
    const id = '9223372036854775807'
    const input = { text: '整理工单', providerId: 'codex' }
    expect(newConversationSchema.parse({ ...input, defaultExpertId: id }).defaultExpertId).toBe(id)
    expect(continueSchema.parse({ text: input.text, expertOverrideId: id })).toEqual({ text: input.text, expertOverrideId: id })
    for (const invalid of ['a433c800-75c6-4dcd-921d-5315e562cb33', '9223372036854775808', '01', '0', 1]) {
      expect(newConversationSchema.safeParse({ ...input, defaultExpertId: invalid }).success).toBe(false)
      expect(continueSchema.safeParse({ text: input.text, expertOverrideId: invalid }).success).toBe(false)
    }
  })

  it('validates category metadata and accepts earlier name-only records', () => {
    const earlier = { id: '9223372036854775807', name: '巡检', canManage: true }
    const legacy = 'a433c800-75c6-4dcd-921d-5315e562cb33'
    expect(expertFolderSchema.parse(earlier)).toEqual({ ...earlier, icon: 'folder', description: '' })
    expect(expertFolderSchema.safeParse({ ...earlier, id: legacy }).success).toBe(false)
    expect(expertInputSchema.parse({ ...base, folderId: legacy }).folderId).toBe(legacy)
    expect(expertUpdateSchema.parse({ folderId: earlier.id }).folderId).toBe(earlier.id)
    expect(expertUpdateSchema.safeParse({ folderId: '9223372036854775808' }).success).toBe(false)
    expect(expertFolderInputSchema.parse({ name: earlier.name, icon: 'shield', description: ' 汇总巡检结果。 ' }))
      .toEqual({ name: earlier.name, icon: 'shield', description: '汇总巡检结果。' })
    expect(expertFolderInputSchema.safeParse({ name: earlier.name, icon: 'invalid' }).success).toBe(false)
    expect(expertFolderInputSchema.safeParse({ name: earlier.name, description: '字'.repeat(1001) }).success).toBe(false)
  })
})
