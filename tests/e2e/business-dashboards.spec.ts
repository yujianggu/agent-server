import { expect, test } from './fixture'

const embedUrl = 'https://bi.example.test/quality/embedded'

test('通过一级菜单创建目录，嵌入外部报表并通过直达链接恢复', async ({ page, context }) => {
  let failRefresh = false
  await page.route('**/api/v1/business-dashboards', route => {
    if (!failRefresh) return route.continue()
    failRefresh = false
    return route.fulfill({ status: 503, json: { success: false, error: { code: 'UNAVAILABLE', message: '暂时无法刷新目录' } } })
  })
  await context.route(embedUrl, route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: '<h1>质量趋势报表</h1><button onclick="document.querySelector(\'h1\').textContent=\'已切换到本月\'">本月</button>',
  }))
  const home = await page.goto('/')
  expect(home?.headers()['x-frame-options']).toBe('DENY')
  const nav = page.getByRole('navigation', { name: '一级菜单' })
  const entry = nav.getByRole('button', { name: '业务看板', exact: true })
  await entry.click()
  await expect(entry).toHaveAttribute('aria-current', 'page')
  await expect(page).toHaveURL(/\/business-dashboards$/)
  const main = page.getByRole('main')
  const sidebar = page.getByRole('complementary', { name: '业务看板菜单' })
  const pinned = sidebar.getByRole('region', { name: '置顶看板', exact: true })
  const allReports = sidebar.getByRole('region', { name: '全部看板', exact: true })
  await expect(allReports.getByRole('link', { name: '全部看板' })).toHaveAttribute('aria-current', 'page')
  await expect(allReports.getByText('暂无看板目录')).toBeVisible()
  await expect(pinned.getByText('暂无置顶看板')).toBeVisible()
  await sidebar.getByRole('button', { name: '新建看板', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '新建目录' })).toBeVisible()
  await page.getByRole('textbox', { name: '目录名称' }).fill('验收质量目录')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  const createReport = page.getByRole('dialog', { name: '新建看板' })
  await expect(createReport.getByRole('combobox', { name: '所属目录' })).toHaveValue(/^\d+$/)
  await expect(createReport.getByRole('textbox', { name: '看板名称' })).toBeEmpty()
  await page.getByRole('textbox', { name: '看板名称' }).fill('合格率趋势')
  const address = page.getByRole('textbox', { name: '嵌入地址' })
  await address.fill('http://bi.example.test/quality/embedded')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('HTTPS')
  await address.fill(embedUrl)
  await page.getByRole('button', { name: '保存', exact: true }).click()
  const folder = main.getByRole('region', { name: '验收质量目录' })
  await expect(folder).toBeVisible()
  const [sidebarBounds, mainBounds] = await Promise.all([sidebar.boundingBox(), main.boundingBox()])
  expect(mainBounds?.x).toBe((sidebarBounds?.x ?? 0) + (sidebarBounds?.width ?? 0))
  const directoryToggle = sidebar.getByRole('button', { name: '验收质量目录', exact: true })
  const reportLink = allReports.getByRole('link', { name: '合格率趋势' })
  await expect(directoryToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(reportLink).toBeVisible()
  await directoryToggle.click()
  await expect(directoryToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(reportLink).toBeHidden()
  await directoryToggle.press('Enter')
  await reportLink.click()
  await expect(page).toHaveURL(/\/business-dashboards\/\d+$/)
  await expect(reportLink).toHaveAttribute('aria-current', 'page')
  const frame = main.locator('iframe[title="合格率趋势"]')
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms')
  await expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer')
  await expect(frame.contentFrame().getByRole('heading', { name: '质量趋势报表' })).toBeVisible()
  await frame.contentFrame().getByRole('button', { name: '本月' }).click()
  await expect(frame.contentFrame().getByRole('heading', { name: '已切换到本月' })).toBeVisible()
  await reportLink.hover()
  await allReports.getByRole('button', { name: '置顶看板 合格率趋势', exact: true }).click()
  const pinnedReport = pinned.getByRole('link', { name: '合格率趋势' })
  await expect(pinnedReport).toHaveAttribute('aria-current', 'page')
  await expect(frame.contentFrame().getByRole('heading', { name: '已切换到本月' })).toBeVisible()

  await sidebar.getByRole('button', { name: '新建目录', exact: true }).click()
  await page.getByRole('textbox', { name: '目录名称' }).fill('待重命名目录')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  const folderToRename = sidebar.getByRole('button', { name: '待重命名目录', exact: true })
  const rename = sidebar.getByRole('button', { name: '编辑目录 待重命名目录' })
  await folderToRename.focus()
  await rename.press('Enter')
  await expect(page.getByRole('dialog', { name: '编辑目录' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(folderToRename).toBeFocused()
  await rename.press('Enter')
  await page.getByRole('textbox', { name: '目录名称' }).fill('验收归档目录')
  failRefresh = true
  await page.getByRole('button', { name: '保存', exact: true }).click()
  const retry = sidebar.getByRole('button', { name: '重试' })
  await expect(retry).toBeVisible()
  await expect(reportLink).toHaveAttribute('aria-current', 'page')
  await expect(frame.contentFrame().getByRole('heading', { name: '已切换到本月' })).toBeVisible()
  await retry.click()
  const archiveToggle = sidebar.getByRole('button', { name: '验收归档目录', exact: true })
  await archiveToggle.click()
  await expect(archiveToggle).toHaveAttribute('aria-expanded', 'false')
  await archiveToggle.hover()
  await sidebar.getByRole('button', { name: '在验收归档目录中添加看板' }).click()
  await page.getByRole('textbox', { name: '看板名称' }).fill('临时报表')
  await page.getByRole('textbox', { name: '嵌入地址' }).fill(embedUrl)
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(archiveToggle).toHaveAttribute('aria-expanded', 'true')
  await archiveToggle.hover()
  await expect(sidebar.getByRole('button', { name: '删除目录 验收归档目录' })).toBeDisabled()
  await sidebar.getByRole('link', { name: '临时报表' }).hover()
  await sidebar.getByRole('button', { name: '删除看板 临时报表' }).click()
  await page.getByRole('button', { name: '确认删除' }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(sidebar.getByRole('link', { name: '临时报表' })).toHaveCount(0)
  await expect(reportLink).toHaveAttribute('aria-current', 'page')
  await expect(frame.contentFrame().getByRole('heading', { name: '已切换到本月' })).toBeVisible()

  const popup = page.waitForEvent('popup')
  const externalLink = main.getByRole('link', { name: '在新标签页打开' })
  await expect(externalLink).toHaveAttribute('rel', 'noopener noreferrer')
  await externalLink.click()
  const external = await popup
  await expect(external).toHaveURL(embedUrl)
  await external.close()
  await page.reload()
  await expect(frame.contentFrame().getByRole('heading', { name: '质量趋势报表' })).toBeVisible()
  await expect(pinnedReport).toBeVisible()
  await expect(reportLink).toHaveAttribute('aria-current', 'page')
  await sidebar.getByRole('button', { name: '收起二级菜单' }).click()
  await expect(sidebar).toBeHidden()
  const showSidebar = main.getByRole('button', { name: '展开二级菜单' })
  await expect(showSidebar).toBeFocused()
  await showSidebar.press('Enter')
  await expect(sidebar).toBeVisible()
  await expect(reportLink).toHaveAttribute('aria-current', 'page')
  await page.goBack()
  await expect(folder.getByRole('link', { name: '合格率趋势' })).toBeVisible()

  await pinnedReport.click()
  await pinnedReport.hover()
  await pinned.getByRole('button', { name: '取消置顶 合格率趋势' }).click()
  await expect(pinnedReport).toHaveCount(0)
  await expect(reportLink).toBeVisible()
  await reportLink.focus()
  await sidebar.getByRole('button', { name: '编辑看板 合格率趋势' }).press('Enter')
  await page.getByRole('combobox', { name: '所属目录' }).selectOption({ label: '验收归档目录' })
  await page.getByRole('textbox', { name: '看板名称' }).fill('产线合格率')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(main.getByRole('heading', { name: '产线合格率' })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: '产线合格率' })).toHaveAttribute('aria-current', 'page')
  await main.getByRole('link', { name: '业务看板', exact: true }).click()
  const archive = main.getByRole('region', { name: '验收归档目录' })
  await expect(archive.getByRole('link', { name: '产线合格率' })).toBeVisible()
  await expect(folder.getByText('此目录暂无看板')).toBeVisible()

  await directoryToggle.hover()
  await sidebar.getByRole('button', { name: '删除目录 验收质量目录' }).click()
  await page.getByRole('button', { name: '确认删除' }).click()
  await expect(folder).toHaveCount(0)
  await archive.getByRole('link', { name: '产线合格率' }).click()
  await sidebar.getByRole('link', { name: '产线合格率' }).hover()
  await sidebar.getByRole('button', { name: '删除看板 产线合格率' }).click()
  await page.getByRole('button', { name: '确认删除' }).click()
  await expect(page).toHaveURL(/\/business-dashboards$/)
  await expect(archive.getByText('此目录暂无看板')).toBeVisible()
  await archiveToggle.hover()
  await sidebar.getByRole('button', { name: '删除目录 验收归档目录' }).click()
  await page.getByRole('button', { name: '确认删除' }).click()
  await expect(main.getByRole('heading', { name: '暂无看板目录' })).toBeVisible()
})

test('窄屏成员可新建看板，报表禁止嵌入时仍可在新标签页访问', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const folderId = '41'
  const reportId = '42'
  const createdId = '43'
  const restricted = 'https://bi.example.test/quality/restricted'
  const reports = [{ id: reportId, folderId, name: '受限报表', embedUrl: restricted }]
  let submitted: unknown
  await page.route('**/api/v1/business-dashboards/reports', route => {
    submitted = route.request().postDataJSON()
    const report = { id: createdId, folderId, name: '成员新建看板', embedUrl }
    reports.push(report)
    return route.fulfill({ status: 201, json: { success: true, data: report } })
  })
  await page.route('**/api/v1/business-dashboards', route => route.fulfill({ json: {
    success: true,
    data: { canManage: false, folders: [{ id: folderId, name: '质量', reports }] },
  } }))
  await context.route(restricted, route => route.fulfill({
    contentType: 'text/html; charset=utf-8', headers: { 'X-Frame-Options': 'DENY' }, body: '<h1>仅可独立打开</h1>',
  }))
  await page.goto('/')
  await page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '业务看板', exact: true }).click()
  const main = page.getByRole('main')
  const sidebar = page.getByRole('complementary', { name: '业务看板菜单' })
  await expect(sidebar).toBeVisible()
  await expect(sidebar.getByRole('button', { name: '新建看板', exact: true })).toBeEnabled()
  await expect(sidebar.getByRole('button', { name: '新建目录' })).toHaveCount(0)
  await sidebar.getByRole('button', { name: '质量', exact: true }).focus()
  await expect(sidebar.getByRole('button', { name: '在质量中添加看板' })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: /编辑目录|删除目录|编辑看板|删除看板/ })).toHaveCount(0)
  await expect(main.getByRole('button', { name: '新建目录' })).toHaveCount(0)
  await sidebar.getByRole('button', { name: '新建看板', exact: true }).click()
  const create = page.getByRole('dialog', { name: '新建看板' })
  await expect(create.getByRole('combobox', { name: '所属目录' })).toHaveValue(folderId)
  await create.getByRole('textbox', { name: '看板名称' }).fill('成员新建看板')
  await create.getByRole('textbox', { name: '嵌入地址' }).fill(embedUrl)
  await create.getByRole('button', { name: '保存' }).click()
  await expect(sidebar.getByRole('link', { name: '成员新建看板' })).toBeVisible()
  expect(submitted).toEqual({ folderId, name: '成员新建看板', embedUrl })
  await sidebar.getByRole('link', { name: '受限报表' }).click()
  await expect(sidebar).toBeHidden()
  await expect(main.getByRole('button', { name: '编辑看板' })).toHaveCount(0)
  const iframe = main.locator('iframe')
  await expect(iframe).toBeVisible()
  const bounds = await iframe.boundingBox()
  expect(bounds?.x).toBeGreaterThanOrEqual(0)
  expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(390)
  const popup = page.waitForEvent('popup')
  await main.getByRole('link', { name: '在新标签页打开' }).click()
  const external = await popup
  await expect(external.getByRole('heading', { name: '仅可独立打开' })).toBeVisible()
  await external.close()
  await main.getByRole('button', { name: '展开二级菜单' }).click()
  await expect(sidebar.getByRole('link', { name: '受限报表' })).toHaveAttribute('aria-current', 'page')
})

test('普通成员可以在空工作区直接提交首个看板', async ({ page }) => {
  const folderId = '51'
  const report = { id: '52', folderId, name: '首个看板', embedUrl }
  let submitted: unknown
  await page.route('**/api/v1/business-dashboards/reports', route => {
    submitted = route.request().postDataJSON()
    return route.fulfill({ status: 201, json: { success: true, data: report } })
  })
  await page.route('**/api/v1/business-dashboards', route => route.fulfill({ json: {
    success: true,
    data: { canManage: false, folders: submitted ? [{ id: folderId, name: '默认目录', reports: [report] }] : [] },
  } }))
  await page.goto('/business-dashboards')
  const sidebar = page.getByRole('complementary', { name: '业务看板菜单' })
  await sidebar.getByRole('button', { name: '新建看板', exact: true }).click({ timeout: 5000 })
  const create = page.getByRole('dialog', { name: '新建看板' })
  await expect(create.getByText(/默认目录/)).toBeVisible()
  await create.getByRole('textbox', { name: '看板名称' }).fill(report.name)
  await create.getByRole('textbox', { name: '嵌入地址' }).fill(embedUrl)
  await create.getByRole('button', { name: '保存' }).click()
  const folder = sidebar.getByRole('region', { name: '默认目录', exact: true })
  await expect(folder.getByRole('link', { name: report.name })).toBeVisible()
  expect(submitted).toEqual({ name: report.name, embedUrl })
})

test('legacy 看板深链加载后替换为 canonical decimal URL', async ({ page }) => {
  const legacyId = 'c7ccdb1b-b5d4-417e-ab77-fd4deb3dbcd7'
  await page.route('**/api/v1/business-dashboards/reports/' + legacyId, route => route.fulfill({
    json: { success: true, data: { id: '72' } },
  }))
  await page.route('**/api/v1/business-dashboards', route => route.fulfill({ json: {
    success: true,
    data: { canManage: false, folders: [{ id: '71', name: '质量', reports: [
      { id: '72', folderId: '71', name: '质量月报', embedUrl: 'https://bi.example.test/quality/embedded' },
    ] }] },
  } }))
  await page.goto('/business-dashboards/' + legacyId)
  await expect(page).toHaveURL(/\/business-dashboards\/72$/)
  await expect(page.getByRole('heading', { name: '质量月报' })).toBeVisible()
})

test.describe('触屏业务看板', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('目录和看板的管理按钮可直接触达', async ({ page }) => {
    const folderId = '61'
    await page.route('**/api/v1/business-dashboards', route => route.fulfill({ json: {
      success: true,
      data: { canManage: true, folders: [{ id: folderId, name: '质量', reports: [
        { id: '62', folderId, name: '质量月报', embedUrl },
      ] }] },
    } }))
    await page.goto('/')
    await page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '业务看板', exact: true }).tap()
    const sidebar = page.getByRole('complementary', { name: '业务看板菜单' })
    await expect(sidebar.getByRole('button', { name: '编辑目录 质量' })).toBeVisible()
    await expect(sidebar.getByRole('button', { name: '删除看板 质量月报' })).toBeVisible()
    await sidebar.getByRole('button', { name: '在质量中添加看板' }).tap()
    const form = page.getByRole('dialog', { name: '新建看板' })
    await expect(form.getByRole('combobox', { name: '所属目录' })).toHaveValue(folderId)
    await form.getByRole('button', { name: '取消' }).tap()
    await expect(sidebar.getByRole('link', { name: '质量月报' })).toBeVisible()
  })
})
