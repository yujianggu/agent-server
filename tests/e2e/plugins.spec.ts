import { expect, test } from './fixture'
import { seedInstalledDirectory } from './plugin-fixture'

test('插件二级菜单沿用首页菜单的布局和样式', async ({ page }) => {
  await page.goto('/')
  const home = page.getByRole('complementary', { name: '首页菜单' })
  const plugins = page.getByRole('complementary', { name: '插件菜单' })
  const menuStyle = (menu: typeof home) => menu.evaluate(element => {
    const [panel, header, title, content] = [element, element.querySelector('header')!,
      element.querySelector('h2')!, element.querySelector('.sidebar-scroll')!].map(node => getComputedStyle(node))
    return [panel.width, panel.backgroundColor, panel.borderRightColor, header.height, header.padding,
      header.borderBottom, title.fontSize, title.fontWeight, content.padding]
  })
  const rowStyle = (row: typeof home) => row.evaluate(element => {
    const style = getComputedStyle(element)
    return [style.height, style.padding, style.gap, style.fontSize, style.fontWeight, style.borderRadius]
  })
  const homeStyle = await menuStyle(home)
  const homeRow = await rowStyle(home.getByRole('button', { name: '个人聊天', exact: true }))

  await page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '插件', exact: true }).click()
  await expect(plugins.getByRole('heading', { name: '插件', exact: true })).toBeVisible()
  expect(await menuStyle(plugins)).toEqual(homeStyle)

  const market = plugins.getByRole('region', { name: '市场', exact: true })
  const toggle = market.getByRole('button', { name: '市场', exact: true })
  const pluginEntry = market.getByRole('button', { name: '插件市场', exact: true })
  const skillEntry = market.getByRole('button', { name: '技能市场', exact: true })
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(await rowStyle(toggle)).toEqual(homeRow)
  await expect(pluginEntry).toHaveAttribute('aria-current', 'page')
  await expect(skillEntry).toBeVisible()
  expect((await skillEntry.boundingBox())!.x).toBeGreaterThan((await toggle.boundingBox())!.x)

  await toggle.press('Space')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(pluginEntry).toBeHidden()
  await expect(skillEntry).toBeHidden()
  await expect(plugins.getByRole('button', { name: '已安装插件', exact: true })).toBeVisible()
  await toggle.press('Enter')
  await skillEntry.click()
  await expect(skillEntry).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('main').getByRole('heading', { name: '技能市场', exact: true })).toBeVisible()
})

test('插件二级菜单按开发、已装插件和市场排列，新用户没有安装记录', async ({ page }) => {
  await page.goto('/plugins')
  const sidebar = page.getByRole('complementary', { name: '插件菜单' })
  const groups = sidebar.getByRole('region')
  await expect(groups).toHaveCount(3)
  await expect(groups.nth(0)).toHaveAccessibleName('插件开发')
  await expect(groups.nth(1)).toHaveAccessibleName('已装插件')
  await expect(groups.nth(2)).toHaveAccessibleName('市场')
  const installed = sidebar.getByRole('region', { name: '已装插件', exact: true })
  const toggle = installed.getByRole('button', { name: '已装插件', exact: true })
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await toggle.press('Space')
  await expect(installed.getByRole('button', { name: '已安装插件', exact: true })).toBeHidden()
  await toggle.press('Enter')

  const main = page.getByRole('main')
  const plugins = installed.getByRole('button', { name: '已安装插件', exact: true })
  await plugins.click()
  await expect(plugins).toHaveAttribute('aria-current', 'page')
  await expect(main.getByRole('heading', { name: '已安装插件', exact: true })).toBeVisible()
  await expect(main.getByText('还没有已安装的插件')).toBeVisible()
  await expect(main.getByRole('button', { name: '添加', exact: true })).toHaveCount(0)

  const skills = installed.getByRole('button', { name: '已安装技能', exact: true })
  await skills.click()
  await expect(skills).toHaveAttribute('aria-current', 'page')
  await expect(main.getByRole('heading', { name: '已安装技能', exact: true })).toBeVisible()
  await expect(main.getByText('暂无已安装技能')).toBeVisible()
  await expect(main.getByRole('button', { name: '创建技能', exact: true })).toHaveCount(0)
})

test('插件市场和技能市场的工作区头部布局一致', async ({ page }) => {
  const main = page.getByRole('main')
  const header = main.locator('.market-header')
  const title = header.getByRole('heading', { level: 1 })
  const action = header.getByRole('button', { name: '管理市场', exact: true })
  const layout = async () => {
    const [frame, heading, add] = await Promise.all([header.boundingBox(), title.boundingBox(), action.boundingBox()])
    return { frame, titleStart: [heading?.x, heading?.y, heading?.height], add }
  }

  for (const width of [1040, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/plugins')
    await expect(title).toHaveText('插件市场')
    await expect(header.getByRole('searchbox', { name: '搜索插件' })).toBeVisible()
    await expect(action).toBeVisible()
    const pluginLayout = await layout()

    await page.getByRole('complementary', { name: '插件菜单' }).getByRole('button', { name: '技能市场' }).click()
    await expect(title).toHaveText('技能市场')
    await expect(header.getByRole('searchbox', { name: '搜索技能' })).toBeVisible()
    await expect(action).toBeVisible()
    expect(await layout()).toEqual(pluginLayout)
  }
})

test('从一级菜单搜索个人插件并移除，刷新后保留个人状态', async ({ page, request }) => {
  await seedInstalledDirectory(page, request, { plugins: ['github', 'gmail'] })
  await page.goto('/')
  const rail = page.getByRole('navigation', { name: '一级菜单' })
  const entry = rail.getByRole('button', { name: '插件', exact: true })
  await expect(entry).toBeEnabled()
  await entry.click()
  await expect(page).toHaveURL(/\/plugins$/)
  await expect(entry).toHaveAttribute('aria-current', 'page')

  const main = page.getByRole('main')
  const sidebar = page.getByRole('complementary', { name: '插件菜单' })
  const myPlugins = sidebar.getByRole('button', { name: '已安装插件', exact: true })

  await sidebar.getByRole('button', { name: '搜索已安装插件', exact: true }).click()
  const installedSearch = main.getByRole('searchbox', { name: '搜索已安装插件', exact: true })
  await expect(installedSearch).toBeFocused()
  const gmail = main.getByRole('button', { name: /^Gmail/ })
  const github = main.getByRole('button', { name: /^GitHub/ })
  await installedSearch.fill('gMaIL')
  await expect(gmail).toBeVisible()
  await expect(github).toHaveCount(0)
  await gmail.click()
  const detail = page.getByRole('dialog', { name: 'Gmail', exact: true })
  await detail.getByRole('button', { name: '移除插件' }).click()
  await expect(gmail).toHaveCount(0)
  await page.reload()
  await myPlugins.click()
  await expect(github).toBeVisible()
  await expect(gmail).toHaveCount(0)
})

test('窄屏可开发、编辑和安装插件，移除安装后开发记录仍在', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/plugins')
  const sidebar = page.getByRole('complementary', { name: '插件菜单' })
  const main = page.getByRole('main')
  const openView = async (name: string) => {
    await page.getByRole('button', { name: '展开二级菜单' }).click()
    await sidebar.getByRole('button', { name, exact: true }).click()
    await expect(main.getByRole('heading', { name, exact: true })).toBeFocused()
  }

  await openView('开发插件')
  await page.getByRole('button', { name: '添加', exact: true }).click()
  await page.getByRole('menuitem', { name: '上传插件清单' }).click()
  const form = page.getByRole('dialog', { name: '上传插件清单' })
  await form.getByLabel('清单文件').setInputFiles({
    name: 'example.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ name: '报表工具', description: '整理每周报表' })),
  })
  await form.getByRole('button', { name: '保存插件' }).click()
  await expect(form).toBeHidden()
  await expect(main.getByRole('button', { name: /^报表工具/ })).toBeVisible()
  await openView('已安装插件')
  await expect(main.getByText('还没有已安装的插件')).toBeVisible()

  await openView('开发插件')
  await main.getByRole('button', { name: /^报表工具/ }).click()
  await page.getByRole('dialog', { name: '报表工具' }).getByRole('button', { name: '编辑插件' }).click()
  const edit = page.getByRole('dialog', { name: '编辑插件' })
  await edit.getByLabel('插件名称').fill('周报工具')
  await edit.getByRole('button', { name: '保存插件' }).click()
  await main.getByRole('button', { name: /^周报工具/ }).click()
  const detail = page.getByRole('dialog', { name: '周报工具' })
  await detail.getByRole('button', { name: '安装插件' }).click()
  await openView('已安装插件')
  await expect(main.getByRole('button', { name: /^周报工具/ })).toBeVisible()
  await page.reload()
  await openView('已安装插件')
  await main.getByRole('button', { name: /^周报工具/ }).click()
  await detail.getByRole('button', { name: '移除插件' }).click()
  await expect(main.getByText('还没有已安装的插件')).toBeVisible()
  await openView('开发插件')
  await expect(main.getByRole('button', { name: /^周报工具/ })).toBeVisible()
  await openView('技能市场')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('开发插件支持手动创建插件和配置自定义 MCP 地址', async ({ page }) => {
  await page.goto('/plugins')
  await page.getByRole('complementary', { name: '插件菜单' }).getByRole('button', { name: '开发插件', exact: true }).click()
  const main = page.getByRole('main')
  const add = main.getByRole('button', { name: '添加', exact: true })
  await add.press('ArrowDown')
  const create = main.getByRole('menuitem', { name: '创建插件', exact: true })
  await expect(create).toBeFocused()
  await create.press('Enter')
  const form = page.getByRole('dialog', { name: '创建插件' })
  await form.getByLabel('插件名称').fill('资料助手')
  await form.getByLabel('插件说明').fill('整理工作区资料。')
  await form.getByRole('button', { name: '保存插件' }).click()
  await expect(main.getByRole('button', { name: /^资料助手/ })).toBeVisible()

  await add.press('ArrowDown')
  await create.press('End')
  const mcp = main.getByRole('menuitem', { name: '添加自定义 MCP 服务器' })
  await expect(mcp).toBeFocused()
  await mcp.press('Enter')
  const server = page.getByRole('dialog', { name: '添加自定义 MCP 服务器' })
  await server.getByLabel('服务器名称').fill('开发服务')
  await server.getByLabel('服务器地址').fill('https://example.com/mcp')
  await server.getByRole('button', { name: '保存插件' }).click()
  await main.getByRole('button', { name: /^开发服务/ }).click()
  const detail = page.getByRole('dialog', { name: '开发服务' })
  await expect(detail.getByText('https://example.com/mcp')).toBeVisible()
  await expect(detail.getByRole('button', { name: '安装插件' })).toBeVisible()
})
