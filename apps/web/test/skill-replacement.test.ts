import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { SkillReplacementSummary } from '../src/features/plugins/SkillReplacement'

const prompt = {
  name: '旧版周报的替代品', project: { id: '101', name: '研发二组' }, skillCode: 'weekly',
  currentSource: 'repository' as const, currentVersion: 1, currentSourceInfo: { sourceCode: 'repo-a', sourceName: '团队' },
  targetSource: 'repository' as const, targetVersion: 3, targetSourceInfo: { sourceCode: 'repo-b', sourceName: '团队' },
}

test('a plugin replacement identifies the actual project, code and versions even for similarly named sources', () => {
  const html = renderToStaticMarkup(createElement(SkillReplacementSummary, { kind: 'plugin', prompt }))
  expect(html).toContain('项目「研发二组」')
  expect(html).toContain('插件代号')
  expect(html).toContain('weekly')
  expect(html).toMatch(/当前安装.*团队.*repo-a.*v1/)
  expect(html).toMatch(/将要安装.*团队.*repo-b.*v3/)
  expect(html).toContain(prompt.name)
})

test('a personal skill replacement distinguishes author and official sources and renders a legacy version', () => {
  const html = renderToStaticMarkup(createElement(SkillReplacementSummary, { kind: 'skill', prompt: {
    ...prompt, project: null, currentSource: 'mine', currentSourceInfo: null, currentVersion: null,
    targetSource: 'market', targetSourceInfo: null,
  } }))
  expect(html).toContain('当前账号')
  expect(html).toContain('技能代号')
  expect(html).toMatch(/当前安装.*我的技能.*旧版/)
  expect(html).toMatch(/将要安装.*官方技能市场.*v3/)
  expect(html).not.toContain('vnull')
})
