import { describe, expect, it } from 'vitest'
import type { BusinessSystemDirectory } from '@agent-server/protocol'
import {
  businessSystemsUrl, businessSystemView, isBusinessSystemsRoute, quickSystemResults, readBusinessSystemsRoute,
} from '../src/features/business-systems/model'

const directory: BusinessSystemDirectory = {
  categories: [
    {
      id: 'quality 日常',
      name: '质量管理',
      systems: Array.from({ length: 8 }, (_, index) => ({
        id: `inspection/${index + 1}`,
        name: `质量巡检 ${index + 1}`,
        description: '跟踪巡检和整改',
        productOwnerName: index === 7 ? '林雨桐' : null,
        technicalOwnerName: index === 0 ? 'Tech Lead' : null,
        url: null,
      })),
    },
    {
      id: 'safety',
      name: '安全管理',
      systems: [{
        id: 'hazards', name: '安全隐患排查', description: null, productOwnerName: '陈思宁',
        technicalOwnerName: '林雨桐', url: null,
      }],
    },
    { id: 'empty', name: '空分组', systems: [] },
  ],
}

describe('业务系统目录', () => {
  it('使用 URL 保存目录分组、名称查询和目标系统', () => {
    const location = { categoryId: 'quality 日常', systemId: 'inspection/8', query: '巡检 & 安全' }
    const route = businessSystemsUrl(location)
    expect(isBusinessSystemsRoute(route)).toBe(true)
    expect(isBusinessSystemsRoute('/business-systems/not-a-page')).toBe(false)
    expect(readBusinessSystemsRoute(route)).toEqual(location)
    expect(readBusinessSystemsRoute(route + '&page=2')).toEqual(location)
    expect(businessSystemsUrl()).toBe('/business-systems')
  })

  it('默认展示各分组的全部卡片，隐藏空分组', () => {
    const view = businessSystemView(directory, {})
    expect(view.total).toBe(9)
    expect(view.groups.map(({ name, systems }) => [name, systems.length]))
      .toEqual([['质量管理', 8], ['安全管理', 1]])
  })

  it('同时应用分类和人员搜索，返回全部匹配系统', () => {
    const acrossCategories = businessSystemView(directory, { query: ' 林雨桐 ' })
    expect(acrossCategories.groups.map(({ id }) => id)).toEqual(['quality 日常', 'safety'])
    expect(businessSystemView(directory, { query: '巡检' }).groups[0]?.systems).toHaveLength(8)
    const filtered = businessSystemView(directory, { categoryId: 'quality 日常', query: 'tech lead' })
    expect(filtered.groups[0]?.systems.map(({ id }) => id)).toEqual(['inspection/1'])
  })

  it('在完整分类里定位目标系统，并为已失效目标提供回退状态', () => {
    const view = businessSystemView(directory, { categoryId: 'safety', systemId: 'inspection/8' })
    expect([view.categoryId, view.selectedSystemId]).toEqual(['quality 日常', 'inspection/8'])
    expect(view.groups[0]?.systems).toHaveLength(8)
    expect(view.groups[0]?.systems.at(-1)?.id).toBe('inspection/8')

    const unavailable = businessSystemView(directory, { categoryId: 'retired', systemId: 'retired-system' })
    expect(unavailable.unavailableSystem).toBe(true)
    expect(unavailable.categoryId).toBeUndefined()
    expect(unavailable.groups).toHaveLength(2)
    expect(businessSystemView(directory, readBusinessSystemsRoute('/business-systems?category=quality+日常&page=5'))
      .groups[0]?.systems).toHaveLength(8)
  })

  it('快捷列表只按系统名称搜索，并保留分组定位信息', () => {
    expect(quickSystemResults(directory, ' 林雨桐 ')).toEqual([])
    expect(quickSystemResults(directory, ' 巡检 8 ').map(({ categoryId, name, id }) => [categoryId, name, id]))
      .toEqual([['quality 日常', '质量巡检 8', 'inspection/8']])
  })
})
