import { expect, test } from 'vitest'
import { createMarketSourceSchema, repositorySkillInstallationSchema } from '../src/market.js'
test('external source roots are relative and pinned versions are visible', () => {
  const source = {
    kind: 'skill',
    sourceCode: 'openai',
    name: 'OpenAI',
    gitProvider: 'github',
    repoUrl: 'https://github.com/example/skills',
    defaultBranch: 'main',
  }
  expect(createMarketSourceSchema.parse({ ...source, skillsRoot: 'skills/.curated' }).skillsRoot).toBe('skills/.curated')
  for (const skillsRoot of ['..', '../a', '/a', 'foo//a', '.git/HEAD']) {
    expect(createMarketSourceSchema.safeParse({ ...source, skillsRoot }).success).toBe(false)
  }
  const item = {
    itemId: '1',
    sourceCode: 'openai',
    sourceName: 'OpenAI',
    title: 'PDF',
    summary: 'Test',
    authorName: null,
    commit: 'a'.repeat(40),
    installedAt: new Date().toISOString(),
    version: 1,
    latestVersion: 2,
  }
  expect(repositorySkillInstallationSchema.parse(item)).toEqual(item)
})
