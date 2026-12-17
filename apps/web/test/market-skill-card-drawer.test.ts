import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMarketItemSchema, type MarketItem } from '@agent-server/protocol'
import { expect, test } from 'vitest'
import { MarketSkillCardDrawer } from '../src/features/plugins/MarketSkillCardDrawer'

const card: MarketItem = {
  ...createMarketItemSchema.parse({ kind: 'skill', sourceCode: 'reports', title: '周报', summary: '整理记录' }),
  id: '25', sourceName: '团队仓库', skillCode: 'weekly-report',
  browseUrl: 'https://github.com/example/reports', publishedAt: null,
}
const props = { busy: false, sources: [], close: () => {}, save: () => {} }
const render = (options: Partial<Parameters<typeof MarketSkillCardDrawer>[0]>) =>
  renderToStaticMarkup(createElement(MarketSkillCardDrawer, { ...props, ...options }))

test('skill card drawers share the admin layout and keep the editor in create and update modes', () => {
  const create = render({})
  const edit = render({ item: card, error: '代号冲突' })
  for (const html of [create, edit]) {
    expect(html).toContain('admin-drawer')
    expect(html).toContain('SKILL.md')
    expect(html).not.toContain('预览卡片')
    expect(html).toContain('保存卡片')
    expect(html).toContain('技能名称')
    expect(html).toContain('技能代号')
    expect(html).not.toContain('name="skillCode"')
  }
  expect(create).toContain('新建卡片')
  expect(edit).toContain('修改卡片')
  expect(edit).toContain('weekly-report')
  expect(edit).toContain('role="alert">代号冲突')
})

test('details show the shared fields in edit order without editable controls or save actions', () => {
  expect(render({ readOnly: true })).not.toMatch(/<form\b|保存卡片/)
  const edit = render({ item: card })
  const details = render({ item: card, readOnly: true })
  for (const html of [edit, details]) {
    const order = ['skill-card-icon', '周报', '技能代号', 'weekly-report', '作者：', 'skill-card-avatar', '简介', '分类', '标签', '仓库信息', '来源', '仓库内路径', '路径类型', 'Git 引用类型']
    let start = 0
    for (const field of order) {
      const position = html.indexOf(field, start)
      expect(position, field).toBeGreaterThanOrEqual(start)
      start = position + field.length
    }
  }
  expect(details).toContain('admin-drawer')
  expect(details).toContain('卡片详情')
  expect(details).not.toMatch(/<(input|select|textarea|form)\b|保存卡片/)
  expect(details).toContain('<dt>来源</dt><dd>团队仓库</dd>')
  expect(details).toContain('<h3>周报</h3>')
  expect(details).toContain('<code>weekly-report</code>')
  expect(details).toContain('<dt>仓库内路径</dt><dd>仓库根目录</dd>')
  expect(details).toContain('<dt>Git 引用类型</dt><dd>来源分支</dd>')
  expect(details).toContain('草稿')
  expect(details).toContain('<dt>上架时间</dt><dd>—</dd>')
  expect(details).toContain('<dt>安装数量</dt><dd>—</dd>')
})

test('synchronized cards display the stored version, installation count and repository target', () => {
  const item: MarketItem = {
    ...card, syncManaged: true, version: 4, installationCount: 0, tags: ['管理', '汇报'],
    repoPath: 'tools/reports/SKILL.md', repoPathType: 'file', repoRefType: 'tag', repoRef: 'v4',
    status: 'published', publishedAt: '2026-12-16T09:30:00.000Z',
  }
  const html = render({ item, readOnly: true })
  for (const value of ['同步管理', 'v4', '管理', '汇报', 'tools/reports/SKILL.md', '文件', '已上架']) {
    expect(html).toContain(value)
  }
  expect(html).toContain('<dt>Git 引用类型</dt><dd>标签</dd>')
  expect(html).toContain('<dt>Git 引用</dt><dd>v4</dd>')
  expect(html).toContain('<dt>安装数量</dt><dd>0</dd>')
  expect(html).not.toContain('<dt>上架时间</dt><dd>—</dd>')
})

test('details show images without exposing address fields or edit controls', () => {
  const item = { ...card, iconUrl: 'https://images.example.test/skill.png', authorName: '林琳',
    authorAvatarUrl: 'https://images.example.test/author.png' }
  for (const readOnly of [true, false]) {
    const html = render({ readOnly, item })
    expect(html).toMatch(/skill-card-icon[^>]*><img[^>]*skill.png/)
    expect(html).toMatch(/skill-card-avatar[^>]*><img[^>]*author.png/)
    expect(html.match(/referrerPolicy="no-referrer"/gi)).toHaveLength(2)
    expect(html).toMatch(/作者：.*skill-card-avatar.*林琳/)
    expect(html).not.toContain('图片地址')
    if (!readOnly) continue
    expect(html).not.toMatch(/更换技能图标|更换作者头像|图标地址|作者头像地址/)
    expect(html).not.toContain('>' + item.iconUrl + '<')
    expect(html).not.toContain('>' + item.authorAvatarUrl + '<')
  }
})

test('create and edit expose the two image buttons and preserve both fields on save', () => {
  for (const html of [render({}), render({ item: card })]) {
    expect(html).not.toContain('图片地址')
    expect(html).toContain('aria-label="更换技能图标"')
    expect(html).toContain('aria-label="更换作者头像"')
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(2)
    for (const field of ['iconUrl', 'authorAvatarUrl']) {
      expect(html).toContain('name="' + field + '"')
    }
  }
})
