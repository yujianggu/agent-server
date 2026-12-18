import { describe, expect, it } from 'vitest'
import {
  adminCreateMarketSourceSchema, adminUpdateMarketSourceSchema, marketSourceIdentifierSchema,
  marketGitCredentialSchema, marketSourceSchema, marketSourceConnectionSchema, marketSourceConnectionResultSchema,
  createMarketItemSchema, createMarketSourceSchema, marketItemSchema, updateMarketItemSchema, updateMarketSourceSchema,
  managedSkillInstallSchema, repositorySkillInstallSchema, managedSkillSourcesSchema, repositorySkillSourcesSchema,
} from '../src/index.js'

const source = { sourceCode: 'supply-quality', kind: 'skill', name: '供应质量', gitProvider: 'gitlab',
  repoUrl: 'https://git.example.com/supply/catalog', defaultBranch: 'main' }
const item = { sourceCode: 'supply-quality', kind: 'skill', title: '质量报告', summary: '汇总质量记录' }

describe('market catalog contracts', () => {
  it('accepts optional positive version guards only for repository installs and preserves plugin readiness', () => {
    expect(repositorySkillInstallSchema.parse({})).toEqual({})
    expect(repositorySkillInstallSchema.parse({ expectedVersion: 2 })).toEqual({ expectedVersion: 2 })
    for (const expectedVersion of ['1', 0, 1.2, null]) {
      expect(repositorySkillInstallSchema.safeParse({ expectedVersion }).success).toBe(false)
    }
    expect(managedSkillInstallSchema.safeParse({ source: 'market', version: 1, expectedVersion: 1 }).success).toBe(false)
    const preview = { commit: 'a'.repeat(40), files: [], directories: [], executable: false, compatibilityReason: 'SKILL_BODY_REQUIRED' }
    for (const schema of [managedSkillSourcesSchema, repositorySkillSourcesSchema]) expect(schema.parse(preview)).toEqual(preview)
  })

  it('separates plugin and skill scan roots and prevents clients from supplying a plugin code', () => {
    const plugin = { ...source, kind: 'plugin', pluginsRoot: 'plugins' }
    expect(createMarketSourceSchema.parse(plugin)).toMatchObject(plugin)
    expect(adminCreateMarketSourceSchema.parse(plugin)).toMatchObject({ ...plugin, enabled: false })
    for (const wrong of [{ ...plugin, skillsRoot: 'skills' }, { ...source, pluginsRoot: 'plugins' },
      { ...plugin, pluginsRoot: '../unsafe' }, { ...plugin, pluginsRoot: '.git/config' }]) {
      expect(createMarketSourceSchema.safeParse(wrong).success).toBe(false)
      expect(adminCreateMarketSourceSchema.safeParse(wrong).success).toBe(false)
    }
    expect(adminCreateMarketSourceSchema.safeParse({ ...plugin, sourceType: 'official' }).success).toBe(false)
    expect(adminUpdateMarketSourceSchema.safeParse({ kind: 'skill', pluginsRoot: 'plugins' }).success).toBe(false)
    expect(updateMarketSourceSchema.safeParse({ pluginsRoot: '' }).success).toBe(true)
    const pluginCard = { ...createMarketItemSchema.parse({ ...item, kind: 'plugin' }), id: '14', sourceName: source.name,
      browseUrl: source.repoUrl, publishedAt: null, skillCode: null, pluginCode: 'review-report' }
    expect(marketItemSchema.parse(pluginCard)).toEqual(pluginCard)
    expect(marketItemSchema.safeParse({ ...pluginCard, kind: 'skill', skillCode: 'other' }).success).toBe(false)
    expect(createMarketItemSchema.safeParse({ ...item, kind: 'plugin', pluginCode: 'untrusted' }).success).toBe(false)
  })

  it('exposes the repository skill code only on returned cards', () => {
    const card = { ...createMarketItemSchema.parse(item), id: '12', sourceName: source.name,
      browseUrl: source.repoUrl, publishedAt: null, skillCode: 'review-report' }
    expect(marketItemSchema.parse(card)).toEqual(card)
    expect(marketItemSchema.parse({ ...card, kind: 'plugin', skillCode: null }).skillCode).toBeNull()
    expect(marketItemSchema.safeParse({ ...card, kind: 'plugin' }).success).toBe(false)
    for (const skillCode of [undefined, null, '', ' ', 'a'.repeat(256), 'a\nb']) {
      expect(marketItemSchema.safeParse({ ...card, skillCode }).success).toBe(false)
    }
    expect(createMarketItemSchema.safeParse({ ...item, skillCode: card.skillCode }).success).toBe(false)
    expect(updateMarketItemSchema.safeParse({ title: '标题', skillCode: card.skillCode }).success).toBe(false)
  })

  it('requires a Git platform and repository when configuring an official source, and still reads older rows', () => {
    const official = { sourceCode: 'official-skill', kind: 'skill', name: '官方技能', sourceType: 'official' }
    const configured = { ...official, gitProvider: source.gitProvider, repoUrl: source.repoUrl }
    const legacy = { ...official, enabled: true, sortOrder: 0, gitProvider: null, repoUrl: null, defaultBranch: null }
    expect(marketSourceSchema.parse(legacy)).toEqual(legacy)
    for (const fields of [official, legacy, { ...official, gitProvider: 'github' }, { ...official, repoUrl: source.repoUrl }]) {
      expect(adminCreateMarketSourceSchema.safeParse(fields).success).toBe(false)
    }
    expect(adminCreateMarketSourceSchema.parse(configured)).toEqual({
      ...configured, enabled: true, sortOrder: 0, defaultBranch: null,
    })
    expect(adminCreateMarketSourceSchema.safeParse({ ...configured, defaultBranch: 'main' }).success).toBe(true)
    expect(adminCreateMarketSourceSchema.safeParse({ ...configured, repoUrl: 'https://git.example.com/?token=abc' }).success).toBe(false)
    expect(adminCreateMarketSourceSchema.parse(source)).toMatchObject({ sourceType: 'repository', enabled: false })
    expect(adminCreateMarketSourceSchema.parse({ ...source, enabled: true }).enabled).toBe(true)
    expect(adminCreateMarketSourceSchema.parse({ ...source, sourceType: 'repository' })).toMatchObject(source)
    expect(adminCreateMarketSourceSchema.safeParse({ ...official, sourceType: 'repository' }).success).toBe(false)
    expect(createMarketSourceSchema.safeParse(official).success).toBe(false)
  })

  it('allows partial admin updates without changing the stable source code', () => {
    const officialUpdate = { sourceType: 'official', gitProvider: 'gitlab', repoUrl: source.repoUrl, defaultBranch: null }
    expect(adminUpdateMarketSourceSchema.parse(officialUpdate)).toEqual(officialUpdate)
    expect(adminUpdateMarketSourceSchema.parse({ sourceType: 'repository', gitProvider: 'github', repoUrl: source.repoUrl,
      defaultBranch: 'main' })).toMatchObject({ sourceType: 'repository' })
    expect(adminUpdateMarketSourceSchema.parse({ enabled: false })).toEqual({ enabled: false })
    for (const patch of [{}, { sourceCode: 'another' }, { sourceType: 'other' }, { repoUrl: 'bad-url' }, { gitProvider: null }, { repoUrl: null }]) {
      expect(adminUpdateMarketSourceSchema.safeParse(patch).success).toBe(false)
    }
    expect(updateMarketSourceSchema.safeParse(officialUpdate).success).toBe(false)
    expect(marketSourceIdentifierSchema.parse({ sourceCode: source.sourceCode })).toEqual({ sourceCode: source.sourceCode })
  })

  it('accepts optional administrative deletion checks for both kinds of source', () => {
    for (const sourceType of ['repository', 'official']) {
      const value = { ...source, sourceType, enabled: true, sortOrder: 0 }
      expect(marketSourceSchema.parse(value)).not.toHaveProperty('deletionBlocker')
      for (const deletionBlocker of ['cards', 'official', 'sync', 'history', null]) {
        const info = { skillCount: 4, publishedCount: 1, deletionBlocker }
        expect(marketSourceSchema.parse({ ...value, ...info })).toMatchObject(info)
      }
      expect(marketSourceSchema.safeParse({ ...value, deletionBlocker: 'invalid' }).success).toBe(false)
    }
  })

  it('only accepts well-formed write-only credentials for official sources', () => {
    const credential = { username: 'git-operator', token: 'example' }
    const official = { ...source, sourceType: 'official', credential }
    expect(adminCreateMarketSourceSchema.parse(official)).toMatchObject(official)
    expect(adminUpdateMarketSourceSchema.parse({ credential })).toEqual({ credential })
    expect(adminCreateMarketSourceSchema.safeParse({ ...source, credential }).success).toBe(false)
    expect(adminUpdateMarketSourceSchema.safeParse({ sourceType: 'repository', credential }).success).toBe(false)
    for (const invalid of [{ username: '' }, { username: 'a:b' }, { username: 'u'.repeat(257) }, { token: '' },
      { token: 'a b' }, { token: 'a\rb' }, { token: 't'.repeat(4097) }, { username: ' a' }, { token: 'x\u200by' }]) {
      expect(marketGitCredentialSchema.safeParse({ ...credential, ...invalid }).success).toBe(false)
    }
    const response = marketSourceSchema.parse({ ...official, enabled: true, sortOrder: 0, credentialConfigured: true })
    expect(response).toMatchObject({ credentialConfigured: true })
    expect(response).not.toHaveProperty('credential')
  })

  it('accepts a validated plugin Git username in source responses only and strips token fields', () => {
    const plugin = { ...source, kind: 'plugin', sourceType: 'official', enabled: true, sortOrder: 0,
      credentialConfigured: true, gitUsername: 'plugin-operator' }
    expect(marketSourceSchema.parse({ ...plugin, token: 'ignored', gitToken: 'ignored' })).toEqual(plugin)
    expect(marketSourceSchema.safeParse({ ...plugin, gitUsername: 'a:b' }).success).toBe(false)
    expect(adminUpdateMarketSourceSchema.safeParse({ gitUsername: plugin.gitUsername }).success).toBe(false)
  })

  it('limits public sources to anonymous read checks and accepts supplied or saved official credentials', () => {
    const input = { gitProvider: source.gitProvider, repoUrl: source.repoUrl, kind: 'skill', sourceType: 'repository', check: 'read' }
    const credential = { username: 'git-operator', token: 'example' }
    expect(marketSourceConnectionSchema.parse(input)).toEqual(input)
    expect(marketSourceConnectionSchema.parse({ ...input, defaultBranch: 'release/latest' })).toMatchObject({ defaultBranch: 'release/latest' })
    expect(marketSourceConnectionSchema.safeParse({ ...input, defaultBranch: '../invalid' }).success).toBe(false)
    for (const invalid of [{ gitProvider: 'other' }, { sourceType: 'official' }, { check: 'write' }, { credential },
      { repoUrl: 'file:///tmp/repo' }, { repoUrl: 'https://token@git.example.com/a/b' }, { repoUrl: 'https://git.example.com/a/b?q=1' }]) {
      expect(marketSourceConnectionSchema.safeParse({ ...input, ...invalid }).success).toBe(false)
    }
    const official = { ...input, sourceType: 'official', check: 'write' }
    expect(marketSourceConnectionSchema.safeParse({ ...official, credential, defaultBranch: 'main' }).success).toBe(false)
    for (const fields of [{ credential }, { sourceCode: 'official-skill' }]) {
      expect(marketSourceConnectionSchema.parse({ ...official, ...fields })).toEqual({ ...official, ...fields })
    }
    expect(marketSourceConnectionResultSchema.parse({ reachable: true })).toEqual({ reachable: true })
    expect(marketSourceConnectionResultSchema.parse({ reachable: true, writable: true })).toMatchObject({ writable: true })
    expect(marketSourceConnectionResultSchema.safeParse({ reachable: false }).success).toBe(false)
  })

  it('defaults new records without applying defaults to partial updates', () => {
    expect(createMarketSourceSchema.parse(source)).toMatchObject({ kind: 'skill', enabled: false, sortOrder: 0 })
    expect(createMarketSourceSchema.safeParse({ ...source, kind: 'both' }).success).toBe(false)
    expect(createMarketItemSchema.parse(item)).toMatchObject({
      status: 'draft', repoPath: '', repoPathType: 'directory', repoRef: null, tags: [],
    })
    expect(updateMarketSourceSchema.parse({ enabled: false })).toEqual({ enabled: false })
    const expectedRevision = 'a'.repeat(64)
    expect(updateMarketItemSchema.parse({ expectedRevision, iconUrl: null })).toEqual({ expectedRevision, iconUrl: null })
    for (const patch of [{ iconUrl: null }, { expectedRevision }, { expectedRevision, status: 'unlisted' },
      { expectedRevision: 'old', summary: 'changed' }]) {
      expect(updateMarketItemSchema.safeParse(patch).success).toBe(false)
    }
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
