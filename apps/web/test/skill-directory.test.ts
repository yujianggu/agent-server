import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createCustomSkill, readSkillDirectory, searchSkills, skillCatalog, writeSkillDirectory,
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
  it('starts with the reference skills in display order and offers Playwright separately', () => {
    const directory = readSkillDirectory('workspace')
    const installed = skillCatalog.filter(skill => directory.installed.includes(skill.id))
    expect(installed.slice(0, 8).map(skill => skill.name)).toEqual([
      '预算数据重新拉取', '预算执行汇总', 'Agent Introspection Debugging', 'Agent Self Evaluation',
      'Agent Sort', 'AI Regression Testing', 'API Design', 'Architecture Decision Records',
    ])
    expect(directory.installed).not.toContain('playwright')
    expect(skillCatalog.filter(skill => skill.scope === '推荐').map(skill => skill.id)).toEqual(['playwright'])
  })

  it('matches descriptions and names case insensitively within a supplied list', () => {
    expect(searchSkills(skillCatalog, '  real browsers  ').map(skill => skill.id)).toEqual(['playwright'])
    expect(searchSkills(skillCatalog, ' 预算 ').map(skill => skill.name)).toEqual(['预算数据重新拉取', '预算执行汇总'])
    expect(searchSkills([], '')).toEqual([])
  })

  it('retains custom skills and installations across reads for only the matching workspace', () => {
    const skill = createCustomSkill(' 我的技能 ', ' 一段描述 ')
    expect(skill).toMatchObject({ name: '我的技能', summary: '一段描述', scope: '个人' })
    writeSkillDirectory('one', { installed: ['playwright', skill.id], custom: [skill] })
    expect(readSkillDirectory('one')).toEqual({ installed: ['playwright', skill.id], custom: [skill] })
    expect(readSkillDirectory('two').custom).toEqual([])
    writeSkillDirectory('one', { installed: [], custom: [skill] })
    expect(readSkillDirectory('one').installed).toEqual([])
  })

  it('drops obsolete, duplicate and malformed entries from existing records', () => {
    const skill = createCustomSkill('个人技能', '自定义')
    writeSkillDirectory('one', { installed: [], custom: [] })
    const key = [...storage.keys()][0]!
    storage.set(key, JSON.stringify({
      installed: [skill.id, 'retired', 'playwright', skill.id, null],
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
