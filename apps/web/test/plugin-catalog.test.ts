import { describe, expect, it } from 'vitest'
import { catalog, parseSavedPlugins, searchPlugins } from '../src/features/plugins/catalog'

describe('plugin directory search', () => {
  it('keeps catalog order and searches within the supplied selection', () => {
    const subset = catalog.filter(plugin => plugin.group === '新品推荐')
    expect(searchPlugins(subset, '   ')).toEqual(subset)
    expect(searchPlugins(subset, 'Gmail')).toEqual([])
    expect(searchPlugins(subset, '  ICLOUD  ').map(plugin => plugin.name))
      .toEqual(['iCloud Mail', 'iCloud Calendar'])
  })

  it('presents the new arrivals in storefront order', () => {
    expect(catalog.filter(plugin => plugin.group === '新品推荐').map(plugin => plugin.name))
      .toEqual(['Shop', 'Best Buy', 'Booking.com', 'iCloud Mail', 'iCloud Calendar', 'ElevenLabs'])
  })

  it('finds plugins by capability and skill', () => {
    expect(searchPlugins(catalog, '合并请求').map(plugin => plugin.name)).toContain('GitHub')
    expect(searchPlugins(catalog, '截图转网页').map(plugin => plugin.name)).toEqual(['Shotproof'])
  })
})

describe('saved plugin selection', () => {
  it('starts a fresh profile with GitHub and Gmail', () => {
    expect(parseSavedPlugins(null)).toEqual(['github', 'gmail'])
    expect(parseSavedPlugins('[]')).toEqual([])
  })

  it.each(['', '{', 'null', '{}', '3'])('recovers from missing or invalid records (%s)', raw => {
    expect(parseSavedPlugins(raw)).toEqual([])
  })

  it('keeps known IDs once in their saved order', () => {
    expect(parseSavedPlugins('["slack",1,"old-plugin","gmail","slack",null]')).toEqual(['slack', 'gmail'])
  })
})
