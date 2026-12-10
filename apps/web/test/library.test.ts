import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { libraryDirectoryUrl, libraryItemUrl, libraryRoute, librarySpaceUrl, isLibraryRoute, libraryReferenceIds } from '../src/features/library/model'
import { LibraryMarkdown } from '../src/features/library/LibraryMarkdown'

const fileId = '028047a0-9358-4d17-9ef9-0d63cfdabe5f'

describe('library workspace', () => {
  it('keeps storage and child space locations separate from aggregate views', () => {
    expect(libraryRoute(libraryDirectoryUrl('mine'))).toEqual({ view: 'mine' })
    expect(libraryRoute('/library/sources/feishu')).toEqual({ view: 'all', sourceId: 'feishu' })
    expect(libraryRoute(librarySpaceUrl('space-x'))).toEqual({ view: 'all', spaceId: 'space-x' })
    expect(libraryRoute(libraryItemUrl(fileId))).toEqual({ view: 'all', itemId: fileId })
    expect(isLibraryRoute('/library?view=recent')).toBe(true)
    expect(isLibraryRoute('/library-other')).toBe(false)
  })

  it('extracts unique item references from markdown', () => {
    const url = libraryItemUrl(fileId)
    const decimal = libraryItemUrl('9007199254740993')
    expect(libraryReferenceIds(`[资料](${url})\n\n[再次引用](${url})\n\n[新资料](${decimal})\n\n[外部](https://example.test${url})`))
      .toEqual([fileId, '9007199254740993'])
  })

  it('renders accessible item names from the catalog and drops unsafe links and missing titles', () => {
    const missing = 'bca25634-ff13-4cac-87fc-100c500bd347'
    const markdown = `**说明** [旧标题](${libraryItemUrl(fileId)}) [保密资料](${libraryItemUrl(missing)}) [危险](javascript:alert)\n\n<img src=x onerror=alert(1)>`
    const html = renderToStaticMarkup(createElement(LibraryMarkdown, {
      markdown,
      labels: { [fileId]: '当前标题' },
      onOpenItem: () => {},
    }))
    expect(html).toContain('<strong>说明</strong>')
    expect(html).toContain('当前标题')
    expect(html).not.toContain('旧标题')
    expect(html).not.toContain('保密资料')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('<img')
  })
})
