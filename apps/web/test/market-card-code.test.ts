import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMarketItemSchema, type MarketItem } from '@agent-server/protocol'
import { expect, test } from 'vitest'
import { marketCardChanges } from '../src/features/plugins/market-skill-batch'
import { MarketAdminPreview, MarketItemForm } from '../src/features/plugins/MarketAdminForms'

const fields = createMarketItemSchema.parse({ kind: 'skill', sourceCode: 'reports', title: '周报', summary: '整理记录' })
const card: MarketItem = { ...fields, id: '25', sourceName: '团队仓库', skillCode: 'weekly-report',
  browseUrl: 'https://github.com/example/reports', publishedAt: null }
const props = { busy: false, sources: [], close: () => {}, save: () => {} }

test('skill cards explain how saved codes are determined without providing an editable field', () => {
  const form = renderToStaticMarkup(createElement(MarketItemForm, { ...props, kind: 'skill', item: card }))
  expect(form).toContain('weekly-report')
  expect(form).toContain('SKILL.md')
  expect(form).toContain('name')
  expect(form).toContain('草稿')
  expect(form).toContain('下架')
  expect(form).not.toContain('name="skillCode"')
  const plugin = renderToStaticMarkup(createElement(MarketItemForm, { ...props, kind: 'plugin' }))
  expect(plugin).not.toContain('技能代号')
  expect(plugin).not.toContain('SKILL.md')
})

test('a saved preview shows source and code, an unsaved preview does not invent a code', () => {
  const preview = (item: typeof fields) => renderToStaticMarkup(createElement(MarketAdminPreview, { item, sourceName: card.sourceName }))
  expect(preview(card)).toContain('团队仓库')
  expect(preview(card)).toContain('weekly-report')
  expect(preview(fields)).toContain('保存时')
  expect(preview({ ...fields, kind: 'plugin' })).not.toContain('技能代号')
})

test('synchronized skill cards keep repository identity and Git reference read-only', () => {
  const item = { ...card, syncManaged: true, version: 2 }
  const html = renderToStaticMarkup(createElement(MarketItemForm, { ...props, kind: 'skill', item }))
  for (const field of ['sourceCode', 'repoPath', 'repoPathType', 'repoRefType', 'repoRef']) {
    expect(html).toMatch(new RegExp('<(?:select|input)(?=[^>]*name="' + field + '")[^>]+(?:disabled|readOnly)'))
  }
  expect(html).toContain('同步')
})

test('synced plugin cards show a read-only plugin code without treating it as a skill', () => {
  const item = { ...card, kind: 'plugin' as const, skillCode: null, pluginCode: 'weekly-tools', syncManaged: true, version: 3 }
  const html = renderToStaticMarkup(createElement(MarketItemForm, { ...props, kind: 'plugin', item }))
  expect(html).toContain('插件代号')
  expect(html).toContain('weekly-tools')
  expect(html).not.toContain('技能代号')
  expect(html).not.toContain('name="pluginCode"')
})

test('card edits send changed fields only and never rewrite synchronized locations or publication state', () => {
  const item = { ...card, tags: ['a', 'b'], status: 'published' as const, syncManaged: true }
  const input = { ...fields, repoPath: 'other', tags: [...item.tags], category: 'office' }
  expect(marketCardChanges(item, input)).toEqual({ category: 'office' })
  expect(marketCardChanges({ ...item, syncManaged: false }, input)).toEqual({ category: 'office', repoPath: 'other' })
  expect(marketCardChanges(item, { ...input, category: null })).toEqual({})
  expect(marketCardChanges(item, { ...input, category: null, tags: [] })).toEqual({ tags: [] })
})
