import { expect, test, type Page } from './fixture'

const preview = [
  '预算数据重新拉取', '预算执行汇总', 'Agent Introspection Debugging',
  'Agent Self Evaluation', 'Agent Sort', 'AI Regression Testing',
]

async function openSkills(page: Page) {
  await page.goto('/plugins')
  const sidebar = page.getByRole('complementary', { name: '自定义' })
  await page.getByRole('heading', { name: '插件', exact: true }).waitFor()
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: '展开二级菜单' }).click()
  await sidebar.getByRole('button', { name: '技能', exact: true }).click()
  return page.getByRole('main')
}

test('技能目录按截图顺序展示六项，展开和搜索均可找到后续技能', async ({ page }) => {
  const main = await openSkills(page)
  const installed = main.getByRole('region', { name: '已安装', exact: true })
  for (const title of preview) await expect(installed.getByText(title, { exact: true })).toBeVisible()
  const names = await installed.innerText()
  expect([...preview].sort((a, b) => names.indexOf(a) - names.indexOf(b))).toEqual(preview)

  const api = installed.getByText('API Design', { exact: true })
  await expect(api).toHaveCount(0)
  await main.getByRole('button', { name: /^查看\s*API Design/ }).click()
  await expect(api).toBeVisible()
  await main.getByRole('button', { name: /^收起/ }).click()
  await expect(api).toHaveCount(0)
  const search = main.getByRole('searchbox', { name: '搜索技能' })
  await search.fill('aPi DeSiGn')
  await expect(api).toBeVisible()
  await expect(installed.getByText(preview[0]!, { exact: true })).toHaveCount(0)

  await search.fill('')
  const recommended = main.getByRole('button', { name: '推荐', exact: true })
  await expect(recommended).toHaveAttribute('aria-pressed', 'true')
  await main.getByRole('button', { name: '个人', exact: true }).click()
  await expect(recommended).toHaveAttribute('aria-pressed', 'false')
  await recommended.click()
  await expect(main.getByText('Automate real browsers from the terminal')).toBeVisible()
})

test('窄屏技能列表按单列展示，推荐技能安装后重新进入仍可查看并移除', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const main = await openSkills(page)
  const first = await main.getByText(preview[0]!, { exact: true }).boundingBox()
  const second = await main.getByText(preview[1]!, { exact: true }).boundingBox()
  expect(first).toBeTruthy()
  expect(second).toBeTruthy()
  expect(second!.x).toBeCloseTo(first!.x, 0)
  expect(second!.y).toBeGreaterThan(first!.y)
  expect(await main.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await main.getByRole('button', { name: /安装技能/ }).click()
  await openSkills(page)
  await main.getByRole('searchbox', { name: '搜索技能' }).fill('playwright')
  const installed = main.getByRole('region', { name: '已安装', exact: true })
  const entry = installed.getByText('Playwright', { exact: true })
  await entry.click()
  await page.getByRole('dialog', { name: 'Playwright', exact: true }).getByRole('button', { name: '移除技能' }).click()
  await expect(entry).toHaveCount(0)
  await expect(main.getByRole('button', { name: /安装技能/ })).toBeVisible()
})

test('个人技能可在同一工作区的两个标签页同步，并通过设置展开', async ({ page, context }) => {
  const main = await openSkills(page)
  const second = await context.newPage()
  const mirror = await openSkills(second)
  await main.getByText('添加', { exact: true }).click()
  await main.getByRole('button', { name: '创建个人技能' }).click()
  const dialog = page.getByRole('dialog', { name: '创建个人技能' })
  await dialog.getByLabel('技能名称').fill('校对摘要')
  await dialog.getByLabel('技能说明').fill('复核工作区摘要。')
  await dialog.getByRole('button', { name: '保存技能' }).click()
  await expect(main.getByRole('region', { name: '浏览技能' }).getByText('校对摘要', { exact: true })).toBeVisible()
  const query = mirror.getByRole('searchbox', { name: '搜索技能' })
  await query.fill('校对摘要')
  await expect(mirror.getByRole('region', { name: '已安装' }).getByText('校对摘要', { exact: true })).toBeVisible()
  await query.fill('')
  await mirror.getByRole('button', { name: '刷新技能' }).click()
  await mirror.getByRole('button', { name: '技能设置' }).click()
  await second.getByLabel('展开全部已安装技能').check()
  await second.keyboard.press('Escape')
  await expect(mirror.getByRole('region', { name: '已安装' }).getByText('校对摘要', { exact: true })).toBeVisible()
})
