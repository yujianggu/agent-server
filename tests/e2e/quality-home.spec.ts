import { randomUUID } from 'node:crypto'
import { expect, test } from './fixture'

test('从质量流程下钻并带入任务，保留已有聊天草稿', async ({ page }) => {
  await page.goto('/chat')
  const composer = page.getByRole('textbox', { name: '输入工作任务' })
  await composer.fill('保留我的质量记录')
  await page.getByRole('button', { name: '首页', exact: true }).click()
  await expect(page.getByRole('heading', { name: '数字质量超级大脑' })).toBeVisible()
  await page.getByRole('button', { name: /问题解决及回溯/ }).click()
  const process = page.getByRole('dialog', { name: '问题解决及回溯' })
  await expect(process.getByText('管理用户安全及案件', { exact: true })).toBeVisible()
  await expect(process.getByRole('listitem')).toHaveCount(6)
  await process.getByRole('button', { name: '用这个流程发起分析' }).click()
  await expect(page).toHaveURL(/\/chat$/)
  await expect(composer).toBeFocused()
  await expect(composer).toHaveValue(/保留我的质量记录\n\n.*QTR[\s\S]+2\.15\.2/)
  await expect(page.getByRole('article', { name: '你的消息' })).toHaveCount(0)
})

test('首页直接录入任务，应用查看业务目录，最近会话可重新打开', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'PQCP 质量问题管理' }).click()
  const app = page.getByRole('dialog', { name: '质量问题管理' })
  await expect(app.getByText('问题解决及回溯', { exact: false })).toBeVisible()
  await app.getByRole('link', { name: /业务系统目录/ }).click()
  await expect(page).toHaveURL(/\/business-systems/)

  await page.getByRole('button', { name: '首页', exact: true }).click()
  const text = '追溯质量问题与验证记录'
  await page.getByRole('textbox', { name: '向质量助手提问' }).fill(text)
  await page.getByRole('button', { name: '进入分析' }).click()
  await expect(page.getByRole('textbox', { name: '输入工作任务' })).toHaveValue(text)
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page).toHaveURL(/\/c\/[\w-]+$/)
  const conversation = page.url()
  await page.getByRole('button', { name: '首页', exact: true }).click()
  const recent = page.getByRole('region', { name: '最近工作' })
  await recent.getByRole('button', { name: '分析草稿', exact: true }).click()
  await expect(recent.getByRole('link', { name: text })).toHaveCount(0)
  await recent.getByRole('button', { name: '全部', exact: true }).click()
  await recent.getByRole('link', { name: text }).click()
  await expect(page).toHaveURL(conversation)
})

test('窄屏首页栏目按顺序显示，打开业务看板后可以返回首页', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/')
  const sections = page.getByRole('navigation', { name: '首页栏目' })
  const links = sections.getByRole('link')
  const names = ['流程知识', '质量应用', '资料空间', '业务看板']
  await expect(links).toHaveCount(names.length)
  for (const [index, name] of names.entries()) {
    await expect(links.nth(index)).toHaveAccessibleName(name)
  }
  const dashboards = sections.getByRole('link', { name: '业务看板' })
  await expect(dashboards).toHaveAttribute('href', '/business-dashboards')
  await dashboards.click()
  await expect(page).toHaveURL(/\/business-dashboards$/)
  await expect(page.getByRole('complementary', { name: '业务看板菜单' })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('heading', { name: '数字质量超级大脑' })).toBeVisible()
  await expect(sections).toBeVisible()
})

test('窄屏可滚动，流程弹窗可用键盘退出', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/')
  const main = page.getByRole('main')
  const home = main.locator('.quality-home')
  await expect(page.getByRole('heading', { name: '数字质量超级大脑' })).toBeVisible()
  await expect.poll(() => home.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0)
  const trigger = page.getByRole('button', { name: /质量体系/ })
  await trigger.click()
  await expect(page.getByRole('dialog', { name: '质量体系' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: '质量体系' })).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await expect(page.getByRole('heading', { name: '常用应用' })).toBeVisible()
})

test('桌面工作面板上下对齐，搜索无结果时仍保持布局', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto('/')
  const recent = page.getByRole('region', { name: '最近工作' })
  const pending = page.getByRole('region', { name: '待我处理' })
  const apps = page.getByRole('region', { name: '常用应用' })
  const hero = page.getByRole('region', { name: '数字质量超级大脑' })
  await expect(hero).toBeVisible()
  expect((await hero.boundingBox())!.height).toBeLessThanOrEqual(300)

  async function expectAligned() {
    await expect(pending).toBeVisible()
    const [left, upper, lower] = await Promise.all([recent.boundingBox(), pending.boundingBox(), apps.boundingBox()])
    expect(left && upper && lower).toBeTruthy()
    expect(Math.abs(left!.y - upper!.y)).toBeLessThan(1)
    expect(Math.abs(left!.y + left!.height - lower!.y - lower!.height)).toBeLessThan(1)
    expect(left!.x + left!.width).toBeLessThan(upper!.x)
  }

  await expectAligned()
  await expect(recent.getByRole('heading')).toBeInViewport()
  const process = page.getByRole('region', { name: '质量流程全景' })
  const processBox = await process.boundingBox()
  const appsBox = await apps.boundingBox()
  expect(processBox!.y).toBeGreaterThan(appsBox!.y + appsBox!.height)
  await recent.getByRole('searchbox', { name: '搜索工作项' }).fill('无匹配的工作项')
  await expect(recent.getByRole('status')).toHaveText('没有匹配的工作项。')
  await expectAligned()

  await page.setViewportSize({ width: 390, height: 844 })
  const [left, upper, lower] = await Promise.all([recent.boundingBox(), pending.boundingBox(), apps.boundingBox()])
  expect(upper!.y).toBeGreaterThanOrEqual(left!.y + left!.height)
  expect(lower!.y).toBeGreaterThanOrEqual(upper!.y + upper!.height)
})

test('最近工作可重试，关联应用定位当前工作区的真实目录项', async ({ page }) => {
  await page.route('**/api/v1/home', (route) => route.fulfill({
    status: 503, json: { success: false, error: { code: 'UNAVAILABLE', message: '会话列表暂时不可用' } },
  }), { times: 1 })
  await page.route('**/api/v1/business-systems', (route) => route.fulfill({
    json: { success: true, data: { categories: [{
      id: 'case-management', name: '质量问题执行', systems: [{
        id: 'tracked-issues', name: '质量问题管理系统', description: null,
        productOwnerName: null, technicalOwnerName: null, url: null,
      }],
    }] } },
  }))
  await page.goto('/')
  const recent = page.getByRole('region', { name: '最近工作' })
  await expect(recent.getByRole('alert')).toBeVisible()
  await recent.getByRole('button', { name: '重新加载' }).click()
  await expect(recent.getByRole('alert')).toHaveCount(0)

  await page.getByRole('button', { name: /问题解决及回溯/ }).click()
  const process = page.getByRole('dialog', { name: '问题解决及回溯' })
  await process.getByRole('button', { name: 'PQCP 质量问题管理' }).click()
  const app = page.getByRole('dialog', { name: '质量问题管理' })
  await app.getByRole('button', { name: '返回流程' }).click()
  await expect(process).toBeVisible()
  await process.getByRole('button', { name: 'PQCP 质量问题管理' }).click()
  await app.getByRole('link', { name: '在业务系统目录中查看' }).click()
  await expect(page).toHaveURL(/\/business-systems\?category=case-management&system=tracked-issues$/)
  await expect(page.getByText('质量问题管理系统', { exact: true })).toBeVisible()
})

test('登记工单、继续分析草稿并完成自己的待办', async ({ page }) => {
  const title = '批次核查 ' + randomUUID().slice(0, 8)
  const source = 'QWO'
  const reference = 'WO-' + randomUUID().slice(0, 8)
  const task = '核对密封条批次清单'
  const note = '已核对试制记录与对应批次'
  await page.goto('/')
  const recent = page.getByRole('region', { name: '最近工作' })
  const pending = page.getByRole('region', { name: '待我处理' })
  await page.getByRole('button', { name: '新建工作项' }).click()
  const create = page.getByRole('dialog', { name: '新建工作项' })
  await create.getByLabel('工作类型').selectOption({ label: '工单' })
  await create.getByLabel('事项名称').fill(title)
  await create.getByLabel('进展说明').fill('已收集试制数据')
  await create.getByLabel('来源系统').fill(source)
  await create.getByLabel('业务编号').fill(reference)
  await create.getByLabel('待办事项').fill(task)
  await create.getByRole('button', { name: '保存工作项' }).click()
  await expect(create).toHaveCount(0)
  await page.reload()

  const search = recent.getByRole('searchbox', { name: '搜索工作项' })
  await search.fill(reference)
  await recent.getByRole('button', { name: '验证任务', exact: true }).click()
  await expect(recent.getByRole('button', { name: new RegExp(title) })).toHaveCount(0)
  await recent.getByRole('button', { name: '工单', exact: true }).click()
  await recent.getByRole('button', { name: new RegExp(title) }).click()
  const detail = page.getByRole('dialog', { name: title })
  await expect(detail).toContainText(reference)
  await detail.getByRole('button', { name: '分析此工作项' }).click()
  const composer = page.getByRole('textbox', { name: '输入工作任务' })
  await expect(composer).toHaveValue(new RegExp(title))
  await page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '首页', exact: true }).click()
  await recent.getByRole('button', { name: '分析草稿', exact: true }).click()
  await recent.getByRole('link', { name: /分析草稿/ }).click()
  await expect(composer).toHaveValue(new RegExp(title))
  await page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '首页', exact: true }).click()

  await page.setViewportSize({ width: 390, height: 844 })
  const todo = pending.getByRole('button', { name: new RegExp(title) })
  await expect(todo).toContainText(task)
  await todo.click()
  await detail.getByRole('button', { name: '登记处理结果' }).click()
  const complete = page.getByRole('dialog', { name: '登记处理结果' })
  await complete.getByLabel('处理记录').fill(note)
  await complete.getByRole('button', { name: '完成此待办' }).click()
  await expect(complete).toHaveCount(0)
  await expect(pending.getByRole('heading', { name: '待我处理' })).toBeFocused()
  await page.reload()
  await recent.getByRole('button', { name: '工单', exact: true }).click()
  await search.fill(reference)
  await recent.getByRole('button', { name: new RegExp(title) }).click()
  await expect(detail).toContainText(note)
  await page.keyboard.press('Escape')
  await expect(todo).toHaveCount(0)
})

test('另一个页面已完成待办时保留当前记录并刷新待办列表', async ({ page, request }) => {
  const title = '复核车门间隙 ' + randomUUID().slice(0, 8)
  const item = await request.post('/api/v1/home/work-items', {
    data: { kind: 'issue', title, task: '确认测量结果' },
  })
  expect(item.status()).toBe(201)
  const { data: { id } } = await item.json()
  expect(id).toMatch(/^[1-9]\d*$/)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const pending = page.getByRole('region', { name: '待我处理' })
  const todo = pending.getByRole('button', { name: new RegExp(title) })
  await todo.click()
  await page.getByRole('dialog', { name: title }).getByRole('button', { name: '登记处理结果' }).click()
  const complete = page.getByRole('dialog', { name: '登记处理结果' })
  await expect(complete).toBeVisible()
  const previous = await request.post('/api/v1/home/work-items/' + id + '/complete', {
    data: { note: '初次测量结果已归档' },
  })
  expect(previous.ok()).toBe(true)
  const note = '复测结果已确认，待追加到原记录'
  await complete.getByLabel('处理记录').fill(note)
  await complete.getByRole('button', { name: '完成此待办' }).click()
  await expect(complete.getByRole('alert')).toContainText('该工作项当前没有待办事项')
  await expect(complete.getByLabel('处理记录')).toHaveValue(note)
  await expect(complete.getByRole('button', { name: '完成此待办' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(pending.getByRole('heading', { name: '待我处理' })).toBeFocused()
  await expect(todo).toHaveCount(0)
})

test('待办逐批展开，在中途和末页都可收起', async ({ page }) => {
  const items = Array.from({ length: 11 }, (_, index) => ({
    id: String(index + 1), kind: 'verification', title: '测试批次 ' + (index + 1), task: '复核检验记录',
    summary: null, source: null, reference: null, dueDate: null, completedAt: null, completionNote: null,
    updatedAt: '2026-12-08T00:00:00.000Z',
  }))
  await page.route('**/api/v1/home/work-items', route => route.fulfill({
    json: { success: true, data: { items } },
  }))
  await page.goto('/')
  const pending = page.getByRole('region', { name: '待我处理' })
  const rows = pending.getByRole('listitem')
  const more = pending.getByRole('button', { name: '显示更多待办' })
  const collapse = pending.getByRole('button', { name: '收起待办' })

  await expect(rows).toHaveCount(3)
  await expect(collapse).toHaveCount(0)
  await more.click()
  await expect(rows).toHaveCount(9)
  await collapse.click()
  await expect(rows).toHaveCount(3)
  await more.click()
  await expect(rows).toHaveCount(9)
  await more.click()
  await expect(rows).toHaveCount(11)
  await expect(more).toHaveCount(0)
  await collapse.click()
  await expect(rows).toHaveCount(3)
  await expect(more).toBeVisible()
})

test('待办数据加载失败时显示重试，恢复后能看到已登记的事项', async ({ page, request }) => {
  const title = '复核路试材料 ' + randomUUID().slice(0, 8)
  const created = await request.post('/api/v1/home/work-items', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { kind: 'verification', title, task: '复核路试报告' },
  })
  expect(created.ok()).toBe(true)
  await page.route('**/api/v1/home/work-items', route => route.fulfill({
    status: 503, json: { success: false, error: { code: 'UNAVAILABLE', message: '暂时无法读取个人工作项' } },
  }), { times: 1 })
  await page.goto('/')
  const pending = page.getByRole('region', { name: '待我处理' })
  await expect(pending.getByRole('alert')).toBeVisible()
  await expect(pending.getByText('暂无个人待办事项')).toHaveCount(0)
  await pending.getByRole('button', { name: /重试|重新加载/ }).click()
  await expect(pending.getByRole('button', { name: new RegExp(title) })).toBeVisible()
  await expect(pending.getByRole('alert')).toHaveCount(0)
})
