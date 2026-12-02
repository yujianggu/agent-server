import { describe, expect, it } from 'vitest'
import {
  addLibraryItemSchema, createLibrarySpaceSchema, libraryItemSchema, updateLibraryOverviewSchema,
} from '../src/library.js'

const sourceId = '12345678-1234-4234-8234-123456789abc'
const spaceId = '12345678-1234-4234-8234-123456789abd'

describe('library request contracts', () => {
  it('accepts a named source-bound space and workspace members', () => {
    expect(createLibrarySpaceSchema.parse({ sourceId, name: ' 质量安全 ', memberIds: [spaceId] }))
      .toEqual({ sourceId, name: '质量安全', memberIds: [spaceId] })
    expect(createLibrarySpaceSchema.safeParse({ sourceId, name: ' ', parentId: spaceId }).success).toBe(false)
  })

  it('requires an overview revision and accepts a blank Markdown document', () => {
    expect(updateLibraryOverviewSchema.parse({ markdown: '', revision: 0 })).toEqual({ markdown: '', revision: 0 })
    expect(updateLibraryOverviewSchema.safeParse({ markdown: '# 概览' }).success).toBe(false)
    expect(updateLibraryOverviewSchema.safeParse({ markdown: '无效\u0000内容', revision: 1 }).success).toBe(false)
  })

  it('validates source registration inputs independently', () => {
    expect(addLibraryItemSchema.safeParse({ kind: 'link', sourceId, url: 'https://team.feishu.cn/base/abc' }).success).toBe(true)
    expect(addLibraryItemSchema.safeParse({ kind: 'link', sourceId, url: 'file:///secret' }).success).toBe(false)
    expect(addLibraryItemSchema.safeParse({ kind: 'external', sourceId, key: 'folder/example.md', spaceId }).success).toBe(true)
    expect(addLibraryItemSchema.safeParse({ kind: 'upload', sourceId, name: 'a.md', contentBase64: 'invalid!' }).success).toBe(false)
  })

  it('requires a stable version for entries usable in chat', () => {
    const item = {
      id: spaceId, sourceId, name: '巡检问题跟踪', type: 'base', updatedAt: '2026-12-02T10:00:00+08:00',
      versionId: null, spaceIds: [], canPreview: false, canUseInChat: false,
    }
    expect(libraryItemSchema.parse(item)).toEqual(item)
    expect(libraryItemSchema.safeParse({ ...item, canUseInChat: true }).success).toBe(false)
  })
})
