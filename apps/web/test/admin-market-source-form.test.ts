import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import type { MarketSource } from '@agent-server/protocol'
import { AdminMarketSourceForm } from '../src/features/plugins/AdminMarketSourceForm'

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
