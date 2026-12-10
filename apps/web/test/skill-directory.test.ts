import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createCustomSkill, readSkillDirectory, searchSkills, skillCatalog, skillStorageKey, writeSkillDirectory,
} from '../src/features/plugins/skill-directory'

let storage: Map<string, string>
beforeEach(() => {
  storage = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('skill directory', () => {
  it('starts a fresh profile without installed skills', () => {
    expect(readSkillDirectory('workspace')).toEqual({ installed: [], custom: [] })
  })

  it('persists a developed skill and its instructions without installing it', () => {
    const skill = createCustomSkill(' 校对 ', ' 复核摘要 ', ' 检查摘要中的专有名词。 ')
    expect(skill).toMatchObject({ name: '校对', instructions: '检查摘要中的专有名词。' })
    writeSkillDirectory('author', { installed: [], custom: [skill] })
    expect(readSkillDirectory('author')).toEqual({ installed: [], custom: [skill] })
    expect(readSkillDirectory('other')).toEqual({ installed: [], custom: [] })
  })

  it('restores the selected icon and ignores unsupported icon values', () => {
    const skill = createCustomSkill('文档整理', '整理资料', '', { icon: 'book' })
    const legacy = createCustomSkill('旧技能', '使用默认图标')
    expect(skill.icon).toBe('book')
    storage.set(skillStorageKey('workspace'), JSON.stringify({
      installed: [], custom: [skill, { ...legacy, icon: 'unsupported' }],
    }))
    expect(readSkillDirectory('workspace').custom).toEqual([skill, legacy])
  })

  it('matches descriptions and names case insensitively within a supplied list', () => {
    expect(searchSkills(skillCatalog, '  real browsers  ').map(skill => skill.id)).toEqual(['playwright'])
    expect(searchSkills(skillCatalog, ' 预算 ').map(skill => skill.name)).toEqual(['预算数据重新拉取', '预算执行汇总'])
    expect(searchSkills([], '')).toEqual([])
  })

  it('retains custom skills and installations across reads for only the matching workspace', () => {
    const skill = createCustomSkill(' 我的技能 ', ' 一段描述 ')
    const owner = JSON.stringify(['alice', 'workspace-one'])
    expect(skill).toMatchObject({ name: '我的技能', summary: '一段描述', scope: '个人' })
    writeSkillDirectory(owner, { installed: ['playwright', skill.id], custom: [skill] })
    expect(readSkillDirectory(owner)).toEqual({ installed: ['playwright', skill.id], custom: [skill] })
    expect(readSkillDirectory(JSON.stringify(['bob', 'workspace-one']))).toEqual({ installed: [], custom: [] })
    expect(readSkillDirectory(JSON.stringify(['alice', 'workspace-two']))).toEqual({ installed: [], custom: [] })
    writeSkillDirectory(owner, { installed: [], custom: [skill] })
    expect(readSkillDirectory(owner).installed).toEqual([])
  })

  it('drops obsolete, duplicate and malformed entries from existing records', () => {
    const skill = createCustomSkill('个人技能', '自定义')
    writeSkillDirectory('one', { installed: [], custom: [] })
    const key = [...storage.keys()][0]!
    storage.set(key, JSON.stringify({
      installed: [skill.id, 'retired', 'playwright', skill.id, 'skill-creator', 'skill-installer', null],
      custom: [null, { id: 'playwright' }, skill, skill],
    }))
    expect(readSkillDirectory('one')).toEqual({ installed: [skill.id, 'playwright'], custom: [skill] })
    storage.set(key, '{}')
    expect(() => readSkillDirectory('one')).toThrow()
  })

  it.each([[' ', 'desc'], ['a', ''], ['a'.repeat(81), 'b'], ['a', 'b'.repeat(501)]])(
    'rejects invalid custom skill input', (name, description) => {
      expect(() => createCustomSkill(name, description)).toThrow()
    },
  )
})
