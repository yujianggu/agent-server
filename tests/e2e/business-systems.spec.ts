import { expect, test } from './fixture'

const endpoint = '**/api/v1/business-systems'
const inspectionUrl = 'https://quality.example/inspection'
const quality = {
  id: 'quality', name: '质量管理', systems: [
    { id: 'inspection', name: '质量巡检系统', description: '记录现场巡检结果。',
      productOwnerName: '林雨桐', technicalOwnerName: '周明远', url: inspectionUrl },
    { id: 'trace', name: '质量追溯平台', description: null,
      productOwnerName: null, technicalOwnerName: null, url: null },
    { id: 'reporting', name: '质量报告平台', description: null,
      productOwnerName: null, technicalOwnerName: null, url: null },
    { id: 'planning', name: '质量计划平台', description: null,
      productOwnerName: null, technicalOwnerName: null, url: null },
  ],
}
const safety = {
  id: 'safety', name: '安全管理', systems: Array.from({ length: 7 }, (_, index) => ({
    id: `hazard-${index + 1}`, name: `隐患排查系统 ${index + 1}`, description: '记录隐患整改。',
    productOwnerName: '陈思宁', technicalOwnerName: '许晨阳', url: null,
  })),
}

test('悬停搜索系统并定位到所属分类，刷新和浏览器返回可恢复位置', async ({ page }) => {
  let requests = 0
  await page.route(endpoint, (route) => {
    requests++
    return route.fulfill({ json: { success: true, data: { categories: [quality, safety] } } })
  })
  await page.goto('/')
  const entry = page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '业务系统', exact: true })
  await entry.hover()
  const quick = page.getByRole('region', { name: '业务系统快捷列表' })
  await quick.getByRole('searchbox', { name: '搜索系统名称' }).fill('排查系统 7')
  await quick.getByText('隐患排查系统 7', { exact: true }).click()
  await expect(page).toHaveURL(/\/business-systems\?category=safety&system=hazard-7$/)
  await expect(page.getByRole('main').getByText('隐患排查系统 7', { exact: true })).toBeVisible()
  await expect(quick).toHaveCount(0)
  await expect(page.getByRole('button', { name: '展开二级菜单' })).toHaveCount(0)
  expect(requests).toBe(1)
  await page.getByRole('main').getByRole('button', { name: '安全管理', exact: true }).click()
  await expect(page.getByRole('article', { name: '隐患排查系统 7', exact: true })).toBeHidden()
  await entry.hover()
  await quick.getByRole('searchbox', { name: '搜索系统名称' }).fill('排查系统 7')
  await quick.getByText('隐患排查系统 7', { exact: true }).click()
  await expect(page.getByRole('article', { name: '隐患排查系统 7', exact: true })).toBeFocused()

  await page.reload()
  await expect(page.getByRole('main').getByText('隐患排查系统 7', { exact: true })).toBeVisible()
  await entry.click()
  await expect(page.getByRole('heading', { name: '质量管理', exact: true })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('main').getByText('隐患排查系统 7', { exact: true })).toBeVisible()
})

test('全宽目录按分类和负责人筛选，链接在新标签打开', async ({ page, context }) => {
  await page.route(endpoint, (route) => route.fulfill({ json: { success: true, data: { categories: [quality, safety] } } }))
  await context.route(inspectionUrl, (route) => route.fulfill({ body: '质量巡检' }))
  await page.goto('/business-systems')
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { name: '质量管理', exact: true })).toBeVisible()
  await expect(main.getByRole('heading', { name: '安全管理', exact: true })).toBeVisible()
  const link = main.getByRole('link', { name: '进入系统：质量巡检系统', exact: true })
  await expect(link).toHaveText('进入系统')
  await expect(link).toHaveAttribute('href', inspectionUrl)
  const unavailable = main.getByRole('article', { name: '质量追溯平台' })
  await expect(unavailable.getByText('地址待配置')).toBeVisible()
  await expect(unavailable.getByRole('link', { name: /进入系统/ })).toHaveCount(0)
  const popup = page.waitForEvent('popup')
  await link.click()
  const system = await popup
  await expect(system).toHaveURL(inspectionUrl)
  await system.close()
  await expect(main.getByText('待配置', { exact: true }).first()).toBeVisible()

  await main.getByRole('searchbox', { name: '搜索业务系统' }).fill('周明远')
  await expect(main.getByText('质量巡检系统', { exact: true })).toBeVisible()
  await expect(main.getByText('质量追溯平台', { exact: true })).toHaveCount(0)
  await main.getByRole('combobox', { name: '系统分类' }).selectOption('safety')
  await expect(main.getByText('未找到匹配的业务系统')).toBeVisible()
})

test('分类默认显示四个应用，查看更多只在当前分类内展开', async ({ page }) => {
  const audit = { id: 'audit', name: '审核管理', systems: safety.systems.map((system, index) => ({
    ...system, id: `audit-${index + 1}`, name: `审核系统 ${index + 1}`,
  })) }
  await page.route(endpoint, (route) => route.fulfill({ json: { success: true, data: { categories: [quality, safety, audit] } } }))
  await page.goto('/business-systems')
  const main = page.getByRole('main')
  const safetyGroup = main.getByRole('region', { name: '安全管理', exact: true })
  const auditGroup = main.getByRole('region', { name: '审核管理', exact: true })
  const qualityGroup = main.getByRole('region', { name: '质量管理', exact: true })
  const more = safetyGroup.getByRole('button', { name: '查看更多', exact: true })
  await expect(safetyGroup.getByRole('article')).toHaveCount(4)
  await expect(auditGroup.getByRole('article')).toHaveCount(4)
  await expect(qualityGroup.getByRole('article')).toHaveCount(4)
  await expect(qualityGroup.getByRole('button', { name: '查看更多' })).toHaveCount(0)
  await expect(safetyGroup.getByText('7 个系统', { exact: true })).toBeVisible()
  await expect(main.getByRole('navigation', { name: '系统列表分页' })).toHaveCount(0)

  await more.focus()
  await page.keyboard.press('Enter')
  await expect(safetyGroup.getByRole('article')).toHaveCount(7)
  await expect(safetyGroup.getByRole('article', { name: '隐患排查系统 5', exact: true })).toBeFocused()
  await expect(more).toHaveCount(0)
  await expect(auditGroup.getByRole('article')).toHaveCount(4)
  await expect(page).toHaveURL(/\/business-systems$/)

  const safetyButton = safetyGroup.getByRole('button', { name: '安全管理', exact: true })
  await safetyButton.click()
  await expect(safetyGroup.getByRole('article')).toHaveCount(0)
  await safetyButton.click()
  await expect(safetyGroup.getByRole('article')).toHaveCount(7)
  await main.getByRole('combobox', { name: '系统分类' }).selectOption('safety')
  await expect(safetyGroup.getByRole('article')).toHaveCount(4)
  await expect(more).toBeVisible()
})

test('分类可独立收起和展开，搜索会显示收起分类中的匹配系统', async ({ page }) => {
  await page.route(endpoint, (route) => route.fulfill({ json: { success: true, data: { categories: [quality, safety] } } }))
  await page.goto('/business-systems')
  const main = page.getByRole('main')
  const safetyButton = main.getByRole('button', { name: '安全管理', exact: true })
  const previewCard = main.getByRole('article', { name: '隐患排查系统 4', exact: true })
  const more = main.getByRole('button', { name: '查看更多', exact: true })
  await expect(safetyButton).toHaveAttribute('aria-expanded', 'true')
  await safetyButton.focus()
  await page.keyboard.press('Space')
  await expect(safetyButton).toHaveAttribute('aria-expanded', 'false')
  await expect(safetyButton).toBeFocused()
  await expect(previewCard).toBeHidden()
  await expect(more).toBeHidden()
  await expect(main.getByRole('article', { name: '质量巡检系统' })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(safetyButton).toHaveAttribute('aria-expanded', 'true')
  await expect(previewCard).toBeVisible()
  await expect(more).toBeVisible()
  await safetyButton.click()
  await main.getByRole('searchbox', { name: '搜索业务系统' }).fill('排查系统')
  await expect(main.getByRole('article', { name: '隐患排查系统 7', exact: true })).toBeVisible()
  await expect(main.getByRole('article')).toHaveCount(7)
  await expect(more).toHaveCount(0)
})

test('窄屏可直接打开目录，失败后可重试', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  let failed = true
  await page.route(endpoint, (route) => failed
    ? route.fulfill({ status: 503, json: { success: false, error: { code: 'INTERNAL_ERROR', message: '暂时不可用' } } })
    : route.fulfill({ json: { success: true, data: { categories: [] } } }))
  await page.goto('/')
  await page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '业务系统', exact: true }).click()
  const main = page.getByRole('main')
  await expect(main.getByRole('alert')).toBeVisible()
  failed = false
  await main.getByRole('button', { name: '重试' }).click()
  await expect(main.getByText('暂无业务系统')).toBeVisible()
  await expect(page.getByRole('region', { name: '业务系统快捷列表' })).toHaveCount(0)
})

test('键盘可访问快捷名单，按 Escape 返回一级入口', async ({ page }) => {
  await page.goto('/')
  const entry = page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '业务系统', exact: true })
  await entry.focus()
  await page.keyboard.press('ArrowDown')
  const quick = page.getByRole('region', { name: '业务系统快捷列表' })
  await expect(quick.getByRole('searchbox', { name: '搜索系统名称' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(entry).toBeFocused()
  await expect(entry).toHaveAttribute('aria-expanded', 'false')
  await expect(quick).toHaveCount(0)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Tab')
  await expect(quick.getByRole('link', { name: '查看全部系统' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('main').getByRole('heading', { name: '业务系统', exact: true })).toBeFocused()
  await expect(page.getByRole('main').getByText('暂无业务系统')).toBeVisible()
})
