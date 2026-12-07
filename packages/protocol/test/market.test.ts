import { describe, expect, it } from 'vitest'
import {
  createMarketItemSchema, createMarketSourceSchema, updateMarketItemSchema, updateMarketSourceSchema,
} from '../src/index.js'

const source = { sourceCode: 'supply-quality', kind: 'skill', name: '供应质量', gitProvider: 'gitlab',
  repoUrl: 'https://git.example.com/supply/catalog', defaultBranch: 'main' }
const item = { sourceCode: 'supply-quality', kind: 'skill', title: '质量报告', summary: '汇总质量记录' }

describe('market catalog contracts', () => {
  it('defaults new records without applying defaults to partial updates', () => {
    expect(createMarketSourceSchema.parse(source)).toMatchObject({ kind: 'skill', enabled: true, sortOrder: 0 })
    expect(createMarketSourceSchema.safeParse({ ...source, kind: 'both' }).success).toBe(false)
    expect(createMarketItemSchema.parse(item)).toMatchObject({
      status: 'draft', repoPath: '', repoPathType: 'directory', repoRef: null, tags: [],
    })
    expect(updateMarketSourceSchema.parse({ enabled: false })).toEqual({ enabled: false })
    expect(updateMarketItemSchema.parse({ iconUrl: null })).toEqual({ iconUrl: null })
    expect(updateMarketSourceSchema.safeParse({ sourceCode: 'another' }).success).toBe(false)
    expect(updateMarketItemSchema.safeParse({ kind: 'plugin' }).success).toBe(false)
  })

  it('rejects unsafe URLs and invalid repository locations', () => {
    for (const repoUrl of ['javascript:alert(1)', 'https://token@git.example.com/foo/bar',
      'https://git.example.com/foo/bar?private=1', 'https://git.example.com/foo/bar#readme']) {
      expect(createMarketSourceSchema.safeParse({ ...source, repoUrl }).success).toBe(false)
    }
    expect(createMarketSourceSchema.safeParse({ ...source, sourceCode: 'Supply Quality' }).success).toBe(false)
    for (const repoPath of ['/skills/a', 'skills/../a', 'skills//a', 'skills\\a', '你'.repeat(350)]) {
      expect(createMarketItemSchema.safeParse({ ...item, repoPath }).success).toBe(false)
    }
    expect(createMarketItemSchema.safeParse({ ...item, repoPathType: 'file' }).success).toBe(false)
    expect(createMarketItemSchema.safeParse({ ...item, repoRefType: 'tag' }).success).toBe(false)
    expect(createMarketItemSchema.safeParse({ ...item, repoRefType: 'commit', repoRef: 'main' }).success).toBe(false)
    expect(createMarketItemSchema.safeParse({ ...item, repoPath: '技能/报告/SKILL.md', repoPathType: 'file',
      repoRefType: 'branch', repoRef: 'release/current' }).success).toBe(true)
  })
})
