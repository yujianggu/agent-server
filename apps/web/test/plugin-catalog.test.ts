import { describe, expect, it, vi } from 'vitest'
import { catalog, parseSavedPlugins, searchPlugins } from '../src/features/plugins/catalog'
import { readDirectory } from '../src/features/plugins/local-directory'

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
  it('starts a fresh profile without installed plugins', () => {
    expect(parseSavedPlugins(null)).toEqual([])
    expect(parseSavedPlugins('[]')).toEqual([])
  })

  it.each(['', '{', 'null', '{}', '3'])('recovers from missing or invalid records (%s)', raw => {
    expect(parseSavedPlugins(raw)).toEqual([])
  })

  it('keeps known IDs once in their saved order', () => {
    expect(parseSavedPlugins('["slack",1,"old-plugin","gmail","slack",null]')).toEqual(['slack', 'gmail'])
  })

  it('reads installations only from the current account and workspace key', () => {
    const key = (user: string, workspace: string) => 'plugin-directory.v1.' + JSON.stringify([user, workspace])
    const current = key('alice', 'workspace-one')
    vi.stubGlobal('localStorage', {
      getItem: (name: string) => name === current ? '{"installed":["github"],"custom":[]}' : null,
    })
    try {
      expect(readDirectory(current)).toEqual({ installed: ['github'], custom: [] })
      expect(readDirectory(key('bob', 'workspace-one')).installed).toEqual([])
      expect(readDirectory(key('alice', 'workspace-two')).installed).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
