import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { InstalledSkillsWorkspace } from '../src/features/plugins/InstalledSkillsWorkspace'
import { projectRoute, projectTabs, projectUrl } from '../src/features/projects/model'

test.each([
  ['skills', 'skill', '技能'],
  ['plugins', 'plugin', '插件'],
] as const)('project %s tab has its own URL, heading and loading state', (tab, kind, noun) => {
  expect(projectTabs).toContainEqual([tab, '已装' + noun])
  expect(projectRoute(projectUrl('42', tab))).toMatchObject({ id: '42', tab })
  const html = renderToStaticMarkup(createElement(InstalledSkillsWorkspace, {
    workspaceKey: 'test', plugins: [], project: { id: '42', kind },
  }))
  expect(html).toContain('当前项目生效的' + noun)
  expect(html).toContain('正在读取项目生效' + noun)
  expect(html).not.toContain('安装归属')
})
