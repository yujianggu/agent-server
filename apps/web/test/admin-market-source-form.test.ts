import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import type { MarketSource } from '@agent-server/protocol'
import { AdminMarketSourceForm, scanPath } from '../src/features/plugins/AdminMarketSourceForm'

const official: MarketSource = {
  kind: 'skill', sourceType: 'official', sourceCode: 'official-skill', name: '系统技能',
  enabled: false, sortOrder: 20, gitProvider: null, repoUrl: null, defaultBranch: null,
}
const unavailable = { data: [], error: '', loading: false, reload: () => {} }
const props = { busy: false, marketKinds: unavailable, close: () => {}, save: () => {} }

test('official source details show empty repository fields, status and the configured market label', () => {
  const html = renderToStaticMarkup(createElement(AdminMarketSourceForm, {
    ...props, source: official, readOnly: true,
    marketKinds: { ...unavailable, data: [{ code: 'skill', name: '自定义技能市场' }] },
  }))
  expect(html).toContain('<dt>官方类型</dt><dd>是</dd>')
  expect(html).toContain('<dt>所属市场</dt><dd>自定义技能市场</dd>')
  expect(html).toContain('<dt>仓库地址</dt><dd>—</dd>')
  expect(html).toContain('<dt>状态</dt><dd>已停用</dd>')
  expect(html).toContain('关闭')
  expect(html).not.toContain('保存来源')
})

test('existing sources retain their kind when the dictionary has no currently enabled entries', () => {
  const html = renderToStaticMarkup(createElement(AdminMarketSourceForm, { ...props, source: official }))
  expect(html).toContain('<option value="skill" selected="">skill</option>')
  expect(html).not.toMatch(/<button[^>]*type="submit"[^>]*disabled/)
  const create = renderToStaticMarkup(createElement(AdminMarketSourceForm, props))
  expect(create).toMatch(/<button[^>]*type="submit"[^>]*disabled/)
})

test('external repositories expose their own scan root and fixed internal branch', () => {
  const source = { ...official, sourceType: 'repository' as const, sourceCode: 'team', defaultBranch: 'main',
    repoUrl: 'https://github.com/example/skills', gitProvider: 'github' as const, skillsRoot: 'group/skills' }
  const render = (item: MarketSource, readOnly = false) =>
    renderToStaticMarkup(createElement(AdminMarketSourceForm, { ...props, source: item, readOnly }))
  expect(render(source)).toContain('name="skillsRoot"')
  expect(render(source)).toMatch(/<input[^>]*readOnly=""[^>]*value="external\/team"/)
  expect(render(source, true)).toContain('external/team')
  expect(render(source, true)).toContain('group/skills')
  expect(render({ ...source, kind: 'plugin' })).not.toContain('name="skillsRoot"')
  const plugin = { ...source, kind: 'plugin' as const, skillsRoot: undefined, pluginsRoot: 'group/plugins' }
  expect(render(plugin)).toContain('name="pluginsRoot"')
  expect(render(plugin, true)).toContain('group/plugins')
  expect(render(plugin, true)).toContain('插件根目录')
  expect(render(official)).not.toContain('name="skillsRoot"')
})

test('scan scope combines the GitHub tree URL and optional relative directory only once', () => {
  expect(scanPath('https://github.com/openai/skills/tree/main/skills', 'main')).toBe('skills')
  expect(scanPath('https://github.com/team/repo/tree/team%2Fdev/skills/', 'team/dev', 'tools')).toBe('skills/tools')
  expect(scanPath('https://github.com/openai/plugins', 'main', 'plugins')).toBe('plugins')
  expect(scanPath('https://github.com/tree/main', 'main')).toBe('仓库根目录')
  expect(scanPath('https://gitlab.example.org/tree/main/catalog', 'main', 'plugins')).toBe('plugins')
  expect(scanPath('https://gitlab.example.org/research/teams/tree/main/catalog', 'main', '', 'gitlab')).toBe('仓库根目录')
  expect(scanPath('', 'main')).toBe('仓库根目录')
})
