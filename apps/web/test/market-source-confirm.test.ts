import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import type { MarketSource } from '@agent-server/protocol'
import { MarketSourceDelete } from '../src/features/plugins/MarketSourceDelete'

const source = {
  sourceCode: 'public-tools', sourceType: 'repository', name: '团队工具', kind: 'plugin',
  repoUrl: 'https://github.com/example/tools', defaultBranch: 'main', gitProvider: 'github',
  enabled: true, sortOrder: 1, pluginsRoot: 'plugins', skillCount: 0, publishedCount: 0,
} as const

function preview(targets: MarketSource[]) {
  return renderToStaticMarkup(createElement(MarketSourceDelete, {
    targets, marketNames: new Map([['plugin', '插件市场']]), close() {}, complete() {},
  }))
}

test('protected sources explain the action to take, with no destructive button', () => {
  const html = preview([
    { ...source, deletionBlocker: 'history' },
    { ...source, sourceCode: 'queued', deletionBlocker: 'sync' },
    { ...source, sourceCode: 'official', sourceType: 'official' },
  ])
  for (const label of ['所选来源均无法删除', '本地版本', '同步完成', '官方来源不支持删除', '停用']) expect(html).toContain(label)
  expect(html).not.toContain('确认删除')
})

test('public deletion lists the scan scope and exclusions without mentioning credentials', () => {
  const html = preview([source])
  for (const label of ['团队工具', '插件市场', '已启用', 'main', 'plugins', '排除名单', '保留同步记录']) expect(html).toContain(label)
  expect(html).not.toContain('凭据')
})

test('official source types cannot become deletion candidates even with missing or stale protection metadata', () => {
  const html = preview([source, { ...source, sourceCode: 'first', sourceType: 'official', deletionBlocker: null },
    { ...source, sourceCode: 'second', sourceType: 'official', enabled: false }])
  expect(html).toContain('待删除 1 个，保留 2 个')
  expect(html).toContain('确认删除 1 个来源')
  expect(html).not.toContain('凭据')
})
