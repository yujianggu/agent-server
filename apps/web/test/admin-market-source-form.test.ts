import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import type { MarketSource } from '@agent-server/protocol'
import { AdminMarketSourceForm, scanPath } from '../src/features/plugins/AdminMarketSourceForm'
import { readCredential } from '../src/features/plugins/MarketSourceAccess'

const official: MarketSource = {
  kind: 'skill', sourceType: 'official', sourceCode: 'official-skill', name: '系统技能',
  enabled: false, sortOrder: 20, gitProvider: null, repoUrl: null, defaultBranch: null,
}
const unavailable = { data: [], error: '', loading: false, reload: () => {} }
const props = { busy: false, marketKinds: unavailable, close: () => {}, save: () => {} }
const plugin = {
  ...official, kind: 'plugin', sourceCode: 'official-plugin', name: '官方插件', gitProvider: 'gitlab',
  repoUrl: 'https://git.example.org/team/plugins', credentialConfigured: true, gitUsername: 'plugin-bot',
} as const

test('official plugin drawers display the saved username and a fixed token mask without a token value', () => {
  const detail = renderToStaticMarkup(createElement(AdminMarketSourceForm, { ...props, source: plugin, readOnly: true }))
  expect(detail).toContain('<dt>Git 用户名</dt><dd>plugin-bot</dd>')
  expect(detail).toContain('<dt>Access Token</dt><dd>••••••••</dd>')
  const edit = renderToStaticMarkup(createElement(AdminMarketSourceForm, { ...props, source: plugin }))
  expect(edit).toMatch(/<input[^>]*name="gitUsername"[^>]*value="plugin-bot"/)
  const token = edit.match(/<input[^>]*name="gitToken"[^>]*>/)?.[0]
  expect(token).toContain('placeholder="••••••••"')
  expect(token).not.toContain('value=')
  const missing = { ...plugin, credentialConfigured: false, gitUsername: undefined }
  const empty = renderToStaticMarkup(createElement(AdminMarketSourceForm, { ...props, source: missing, readOnly: true }))
  expect(empty).toContain('<dt>Access Token</dt><dd>未配置</dd>')
  expect(empty).not.toContain('••••••••')
  const unreadable = { ...plugin, gitUsername: undefined }
  const fallback = renderToStaticMarkup(createElement(AdminMarketSourceForm, { ...props, source: unreadable, readOnly: true }))
  expect(fallback).toContain('<dt>Git 用户名</dt><dd>无法读取</dd>')
  expect(renderToStaticMarkup(createElement(AdminMarketSourceForm, { ...props, source: unreadable }))).toContain('无法读取 Git 用户名')
})

test('only an unchanged Git username with no replacement token reuses saved credentials', () => {
  const form = new FormData()
  form.set('gitUsername', plugin.gitUsername)
  expect(readCredential(form, plugin)).toBeUndefined()
  form.set('gitToken', 'replacement')
  expect(readCredential(form, plugin)).toEqual({ username: plugin.gitUsername, token: 'replacement' })
  form.set('gitUsername', 'other')
  form.delete('gitToken')
  expect(readCredential(form, plugin)).toEqual({ username: 'other', token: '' })
})

test('official source details show empty repository fields, status and the configured market label', () => {
  const html = renderToStaticMarkup(createElement(AdminMarketSourceForm, {
    ...props, source: official, readOnly: true,
    marketKinds: { ...unavailable, data: [{ code: 'skill', name: '自定义技能市场' }] },
  }))
  expect(html).toContain('<dt>官方类型</dt><dd>是</dd>')
  expect(html).toContain('<dt>所属市场</dt><dd>自定义技能市场</dd>')
  expect(html).toContain('<dt>分支</dt><dd>—</dd>')
  expect(html).toContain('<dt>仓库地址</dt><dd>—</dd>')
  expect(html).toContain('<dt>状态</dt><dd>已停用</dd>')
  expect(html).toContain('installed/shared')
  expect(html).not.toMatch(/<(input|select|textarea|form)\b/)
  expect(html).not.toContain('同步状态')
  expect(html).toContain('关闭')
  expect(html).not.toContain('保存来源')
})

test('source details distinguish the configured root from the scan path and show read-only market activity', () => {
  const source: MarketSource = {
    ...official, sourceType: 'repository', defaultBranch: 'main', gitProvider: 'github',
    repoUrl: 'https://github.com/example/team/tree/main/tools', skillsRoot: 'skills',
    skillCount: 3, publishedCount: 0, syncStatus: 'partial_success', lastSyncedAt: null,
  }
  const html = renderToStaticMarkup(createElement(AdminMarketSourceForm, { ...props, source, readOnly: true }))
  expect(html).toContain('<dt>技能根目录</dt><dd>skills</dd>')
  expect(html).toContain('<dt>实际扫描目录</dt><dd>tools/skills</dd>')
  expect(html).toContain('<dt>卡片总数</dt><dd>3</dd>')
  expect(html).toContain('<dt>已上架数</dt><dd>0</dd>')
  expect(html).toContain('<dt>同步状态</dt><dd>部分成功</dd>')
  expect(html).toContain('<dt>最近同步时间</dt><dd>—</dd>')
  expect(html).not.toMatch(/<(input|select|textarea|form)\b/)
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
