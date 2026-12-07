import { expect, test, type Page } from './fixture'

const preview = [
  '预算数据重新拉取', '预算执行汇总', 'Agent Introspection Debugging',
  'Agent Self Evaluation', 'Agent Sort', 'AI Regression Testing',
]

async function openSkills(page: Page) {
  await page.goto('/plugins')
  const sidebar = page.getByRole('complementary', { name: '插件菜单' })
  const main = page.getByRole('main')
  await main.getByRole('heading', { name: '插件市场', exact: true }).waitFor()
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: '展开二级菜单' }).click()
  await sidebar.getByRole('button', { name: '我的技能', exact: true }).click()
  return main
}

test('我的技能只按个人和系统分组，搜索按当前标签筛选', async ({ page }) => {
  const main = await openSkills(page)
  const tabs = main.getByRole('tablist', { name: '技能分类' })
  const personal = tabs.getByRole('tab', { name: '个人', exact: true })
  const system = tabs.getByRole('tab', { name: '系统', exact: true })
  const personalPanel = main.getByRole('tabpanel', { name: '个人', exact: true })
  const systemPanel = main.getByRole('tabpanel', { name: '系统', exact: true })

  await expect(tabs.getByRole('tab')).toHaveText(['个人', '系统'])
  await expect(personal).toHaveAttribute('aria-selected', 'true')
  await expect(personalPanel.getByText('预算数据重新拉取', { exact: true })).toBeVisible()
  await expect(personalPanel.getByText('Agent Sort', { exact: true })).toBeVisible()
  await expect(personalPanel.getByText('Skill Creator', { exact: true })).toHaveCount(0)

  await personal.press('ArrowRight')
  await expect(system).toBeFocused()
  await expect(system).toHaveAttribute('aria-selected', 'true')
  await expect(systemPanel.getByText('Skill Creator', { exact: true })).toBeVisible()
  await expect(personalPanel).toBeHidden()

  await main.getByRole('searchbox', { name: '搜索已安装技能' }).fill('Agent Sort')
  await expect(systemPanel.getByText('没有匹配的已安装技能')).toBeVisible()
  await personal.click()
  await expect(personalPanel.getByText('Agent Sort', { exact: true })).toBeVisible()
  await expect(personalPanel.getByText('预算数据重新拉取', { exact: true })).toHaveCount(0)
})

test('个人技能保持目录顺序并支持搜索', async ({ page }) => {
  const main = await openSkills(page)
  const installed = main.getByRole('region', { name: '已安装', exact: true })
  for (const title of preview) await expect(installed.getByText(title, { exact: true })).toBeVisible()
  const names = await installed.innerText()
  expect([...preview].sort((a, b) => names.indexOf(a) - names.indexOf(b))).toEqual(preview)

  const api = installed.getByText('API Design', { exact: true })
  await expect(api).toBeVisible()
  const search = main.getByRole('searchbox', { name: '搜索已安装技能' })
  await search.fill('aPi DeSiGn')
  await expect(api).toBeVisible()
  await expect(installed.getByText(preview[0]!, { exact: true })).toHaveCount(0)
})

test('窄屏个人技能列表按单列展示，移除后刷新仍保留结果', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const main = await openSkills(page)
  expect((await main.getByRole('searchbox', { name: '搜索已安装技能' }).boundingBox())?.width).toBeGreaterThan(100)
  const first = await main.getByText(preview[0]!, { exact: true }).boundingBox()
  const second = await main.getByText(preview[1]!, { exact: true }).boundingBox()
  expect(first).toBeTruthy()
  expect(second).toBeTruthy()
  expect(second!.x).toBeCloseTo(first!.x, 0)
  expect(second!.y).toBeGreaterThan(first!.y)
  expect(await main.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  const installed = main.getByRole('region', { name: '已安装', exact: true })
  const entry = installed.getByText('Agent Sort', { exact: true })
  await entry.click()
  await page.getByRole('dialog', { name: 'Agent Sort', exact: true }).getByRole('button', { name: '移除技能' }).click()
  await expect(entry).toHaveCount(0)
  await openSkills(page)
  await expect(entry).toHaveCount(0)
  await expect(installed.getByText(preview[0]!, { exact: true })).toBeVisible()
})

test('个人技能可在同一工作区的两个标签页同步', async ({ page, context }) => {
  const main = await openSkills(page)
  const second = await context.newPage()
  const mirror = await openSkills(second)
  await main.getByText('添加', { exact: true }).click()
  await main.getByRole('button', { name: '创建个人技能' }).click()
  const dialog = page.getByRole('dialog', { name: '创建个人技能' })
  await dialog.getByLabel('技能名称').fill('校对摘要')
  await dialog.getByLabel('技能说明').fill('复核工作区摘要。')
  await dialog.getByRole('button', { name: '保存技能' }).click()
  await expect(main.getByRole('region', { name: '已安装' }).getByText('校对摘要', { exact: true })).toBeVisible()
  const query = mirror.getByRole('searchbox', { name: '搜索已安装技能' })
  await query.fill('校对摘要')
  await expect(mirror.getByRole('region', { name: '已安装' }).getByText('校对摘要', { exact: true })).toBeVisible()
  await query.fill('')
  await mirror.getByRole('button', { name: '刷新技能' }).click()
  await expect(mirror.getByRole('region', { name: '已安装' }).getByText('校对摘要', { exact: true })).toBeVisible()
})
