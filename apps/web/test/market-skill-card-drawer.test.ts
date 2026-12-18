import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMarketItemSchema, type MarketItem } from '@agent-server/protocol'
import { expect, test } from 'vitest'
import { MarketCatalog } from '../src/features/plugins/MarketCatalog'
import { MarketAdminCards } from '../src/features/plugins/MarketAdminCards'
import { MarketItemForm } from '../src/features/plugins/MarketAdminForms'
import { MarketSkillCardDrawer } from '../src/features/plugins/MarketSkillCardDrawer'

const card: MarketItem = {
  ...createMarketItemSchema.parse({ kind: 'skill', sourceCode: 'reports', title: '周报', summary: '整理记录' }),
  id: '25', sourceName: '团队仓库', skillCode: 'weekly-report',
  browseUrl: 'https://github.com/example/reports', publishedAt: null,
}
const props = { busy: false, sources: [], close: () => {}, save: () => {} }
const render = (options: Partial<Parameters<typeof MarketSkillCardDrawer>[0]>) =>
  renderToStaticMarkup(createElement(MarketSkillCardDrawer, { ...props, ...options }))

test.each(['skill', 'plugin'] as const)('%s drawer and member modal use the shared category select and retain legacy values', kind => {
  const item = { ...card, kind, category: '历史分类' }
  const modal = renderToStaticMarkup(createElement(MarketItemForm, { ...props, item, kind }))
  for (const html of [render({ item }), modal]) {
    expect(html).toMatch(/class="form-select"><select name="category"/)
    expect(html).toMatch(/<option value="历史分类" selected="">历史分类<\/option>/)
    expect(html).not.toContain('<input name="category"')
  }
})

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
  expect(details).not.toContain('源文件')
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
  expect(html).toContain('正在读取技能源文件')
  expect(render({ item: { ...item, version: undefined }, readOnly: true })).not.toContain('源文件')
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

test('plugin drawers reuse the profile, selects and read-only package details without a card preview', () => {
  const item: MarketItem = { ...card, kind: 'plugin', skillCode: null, pluginCode: 'weekly-tools',
    syncManaged: true, version: 3, category: '自定义分类' }
  const edit = render({ item })
  expect(edit).toContain('更换插件图标')
  expect(edit).toContain('插件名称')
  expect(edit).toContain('自定义分类')
  expect(edit.match(/class="form-select"/g)).toHaveLength(4)
  expect(edit).not.toMatch(/技能代号|预览卡片|SKILL.md/)
  const details = render({ readOnly: true, item })
  expect(details).toContain('插件代号')
  expect(details).toContain('weekly-tools')
  expect(details).toContain('源文件')
  expect(details).not.toMatch(/保存卡片|更换插件图标|技能代号/)
  const legacy = render({ readOnly: true, item: { ...item, version: undefined, syncManaged: false, pluginCode: null } })
  expect(legacy).not.toMatch(/保存时|源文件/)
})

test('the plugin catalog renders shared page controls with the code before the name and no row preview', () => {
  const html = renderToStaticMarkup(createElement(MarketAdminCards, {
    kind: 'plugin', revision: 0, sources: [], sourceStatus: null, busy: false, canCreate: true,
    create: () => {}, inspect: () => {}, renderActions: () => null, onBatchNotice: () => {},
  }))
  expect(html).toContain('市场插件列表查询')
  expect(html).toContain('市场插件列表分页')
  expect(html.match(/class="form-select"/g)).toHaveLength(3)
  expect(html).toMatch(/全选当前页.*插件代号.*插件名称.*来源.*分类.*上架状态.*系统安装状态.*上架时间.*操作/)
  expect(html).not.toMatch(/序号|预览卡片/)
})

test.each(['skill', 'plugin'] as const)('%s market toolbar uses common source and category selectors', kind => {
  const html = renderToStaticMarkup(createElement(MarketCatalog, { kind }))
  for (const field of ['来源', '分类']) {
    expect(html).toMatch(new RegExp('<span class="form-select"><select [^>]*aria-label="' + field + '"'))
  }
})
