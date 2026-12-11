import { describe, expect, it } from 'vitest'
import {
  adminCreateMarketSourceSchema, adminUpdateMarketSourceSchema, marketSourceIdentifierSchema,
  createMarketItemSchema, createMarketSourceSchema, updateMarketItemSchema, updateMarketSourceSchema,
} from '../src/index.js'

const source = { sourceCode: 'supply-quality', kind: 'skill', name: '供应质量', gitProvider: 'gitlab',
  repoUrl: 'https://git.example.com/supply/catalog', defaultBranch: 'main' }
const item = { sourceCode: 'supply-quality', kind: 'skill', title: '质量报告', summary: '汇总质量记录' }

describe('market catalog contracts', () => {
  it('accepts official source metadata and keeps repository creation requirements', () => {
    const official = { sourceCode: 'official-skill', kind: 'skill', name: '官方技能', sourceType: 'official' }
    expect(adminCreateMarketSourceSchema.parse(official)).toEqual({
      ...official, enabled: true, sortOrder: 0, gitProvider: null, repoUrl: null, defaultBranch: null,
    })
    expect(adminCreateMarketSourceSchema.parse({ ...official, repoUrl: source.repoUrl })).toMatchObject({ repoUrl: source.repoUrl })
    expect(adminCreateMarketSourceSchema.safeParse({ ...official, defaultBranch: 'main' }).success).toBe(true)
    expect(adminCreateMarketSourceSchema.safeParse({ ...official, repoUrl: 'https://git.example.com/?token=abc' }).success).toBe(false)
    expect(adminCreateMarketSourceSchema.parse(source)).toMatchObject({ sourceType: 'repository' })
    expect(adminCreateMarketSourceSchema.parse({ ...source, sourceType: 'repository' })).toMatchObject(source)
    expect(adminCreateMarketSourceSchema.safeParse({ ...official, sourceType: 'repository' }).success).toBe(false)
    expect(createMarketSourceSchema.safeParse(official).success).toBe(false)
  })

  it('allows partial admin updates without changing the stable source code', () => {
    const officialUpdate = { sourceType: 'official', gitProvider: null, repoUrl: null, defaultBranch: null }
    expect(adminUpdateMarketSourceSchema.parse(officialUpdate)).toEqual(officialUpdate)
    expect(adminUpdateMarketSourceSchema.parse({ sourceType: 'repository', gitProvider: 'github', repoUrl: source.repoUrl,
      defaultBranch: 'main' })).toMatchObject({ sourceType: 'repository' })
    expect(adminUpdateMarketSourceSchema.parse({ enabled: false })).toEqual({ enabled: false })
    for (const patch of [{}, { sourceCode: 'another' }, { sourceType: 'other' }, { repoUrl: 'bad-url' }]) {
      expect(adminUpdateMarketSourceSchema.safeParse(patch).success).toBe(false)
    }
    expect(updateMarketSourceSchema.safeParse(officialUpdate).success).toBe(false)
    expect(marketSourceIdentifierSchema.parse({ sourceCode: source.sourceCode })).toEqual({ sourceCode: source.sourceCode })
  })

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
