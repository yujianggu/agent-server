import { expect, test } from './fixture'

test('插件升级后列表仍在加载时，卸载使用详情中的新提交并立即移除卡片', async ({ page }) => {
  const previous = { itemId: '902', pluginCode: 'weekly', title: '团队周报插件', sourceCode: 'team', sourceName: '团队仓库',
    summary: '整理周报', authorName: null, version: 1, latestVersion: 2, commit: 'a'.repeat(40),
    installedAt: '2026-01-01T00:00:00Z' }
  const next = { ...previous, version: 2, commit: 'b'.repeat(40) }
  const success = (data: object) => ({ json: { success: true, data } })
  const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') })
  const files = [
    file('.codex-plugin/plugin.json', JSON.stringify({ name: 'weekly', version: '2.0.0', skills: './skills/' })),
    file('skills/summary/SKILL.md', '---\nname: summary\ndescription: 周报摘要\n---\n# 周报\n\n按日期整理记录。'),
  ]
  let upgraded = false
  let release!: () => void
  const directory = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v1/market/plugin-installations', async route => {
    if (upgraded) await directory
    await route.fulfill(success({ items: upgraded ? [] : [previous] }))
  })
  const project = { ...previous, projectId: '103', projectName: '研发协作', latestVersion: 1 }
  await page.route('**/api/v1/market/plugin-installations?scope=project', route => route.fulfill(success({ items: [project] })))
  const root = '**/api/v1/market/items/902'
  await page.route(root + '/sources?version=2', route => route.fulfill(success({ commit: next.commit, directories: [], files })))
  await page.route(root + '/installation/sources', route =>
    route.fulfill(success({ commit: upgraded ? next.commit : previous.commit, directories: [], files })))
  await page.route(root + '/installation/refresh', route => {
    upgraded = true
    return route.fulfill(success(next))
  })
  await page.route(root + '/installation', route => route.fulfill(success({ id: previous.itemId })))
  await page.goto('/plugins')
  await page.getByRole('complementary', { name: '插件菜单' }).getByRole('button', { name: '已安装插件', exact: true }).click()
  await page.getByRole('searchbox', { name: '搜索已安装插件' }).fill('WEEKLY')
  const copies = page.getByRole('article', { name: previous.title, exact: true, includeHidden: true })
  const card = copies.filter({ hasText: '个人' })
  await expect(card).toContainText(previous.pluginCode)
  await expect(copies.filter({ hasText: project.projectName })).toContainText(previous.pluginCode)
  await card.getByRole('button', { name: '查看详情' }).click()
  const detail = page.getByRole('dialog', { name: previous.title, exact: true })
  await expect(detail.getByText(previous.pluginCode, { exact: true }).first()).toBeVisible()
  try {
    await detail.getByRole('button', { name: '更新到 v2' }).click()
    await expect(detail).toContainText(next.commit.slice(0, 12))
    await expect(card).toContainText('已安装 v2')
    const removal = page.waitForRequest(request => request.method() === 'DELETE' && request.url().endsWith('/902/installation'))
    await detail.getByRole('button', { name: '移除插件' }).click()
    expect((await removal).postDataJSON()).toEqual({ expectedCommit: next.commit })
    await expect(detail).toHaveCount(0)
    await expect(card).toHaveCount(0)
    await expect(copies.filter({ hasText: project.projectName })).toBeVisible()
  } finally { release() }
})
