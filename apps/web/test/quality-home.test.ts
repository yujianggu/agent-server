import { describe, expect, it } from 'vitest'
import { qualityApplications, qualityProcesses } from '../src/features/quality-home/catalog'
import { appendQualityPrompt, applicationDirectoryUrl, processTask } from '../src/features/quality-home/model'

describe('质量首页', () => {
  it('将流程依据和子流程加入可编辑任务', () => {
    const qtr = qualityProcesses[1]
    const task = processTask(qtr)
    expect(task).toContain(qtr.prompt)
    expect(task).toContain(qtr.source)
    expect(qtr.topics.every((topic) => task.includes(topic))).toBe(true)
  })

  it('保留已有草稿，避免重复加入同一任务和超过字数上限', () => {
    expect(appendQualityPrompt('', ' 质量任务 ')).toBe('质量任务')
    expect(appendQualityPrompt('已有草稿', ' 质量任务 ')).toBe('已有草稿\n\n质量任务')
    expect(appendQualityPrompt('已有草稿\n\n质量任务', '质量任务')).toBe('已有草稿\n\n质量任务')
    expect(appendQualityPrompt('质量任务', '质量任务')).toBe('质量任务')
    expect(appendQualityPrompt('已有草稿', '  ')).toBe('已有草稿')
    expect(appendQualityPrompt('草'.repeat(39_997), '案')).toHaveLength(40_000)
    expect(appendQualityPrompt('草'.repeat(40_000), '质量任务')).toBeUndefined()
  })

  it('仅使用工作区目录的系统标识进行定位', () => {
    const app = qualityApplications[0]
    const base = { description: null, productOwnerName: null, technicalOwnerName: null, url: null }
    const directory = { categories: [{ id: 'quality', name: '质量', systems: [
      { ...base, id: 'tracked-issues', name: '质量问题管理系统' },
    ] }] }
    expect(applicationDirectoryUrl(app, directory)).toBe('/business-systems?category=quality&system=tracked-issues')
    expect(applicationDirectoryUrl(app, { categories: [] })).toBe('/business-systems')
  })

  it('目录存在同名系统时优先使用系统编码，并避免模糊定位', () => {
    const app = qualityApplications[0]
    const base = { name: app.title, description: null, productOwnerName: null, technicalOwnerName: null, url: null }
    const aliases = { id: 'quality', name: '质量', systems: [{ ...base, id: 'alias-a' }, { ...base, id: 'alias-b' }] }
    const primary = { id: 'primary', name: '正式系统', systems: [{ ...base, id: 'pqcp' }] }
    expect(applicationDirectoryUrl(app, { categories: [aliases, primary] })).toBe('/business-systems?category=primary&system=pqcp')
    expect(applicationDirectoryUrl(app, { categories: [aliases] })).toBe('/business-systems')
  })
})
