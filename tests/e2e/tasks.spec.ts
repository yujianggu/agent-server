import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from './fixture'

const tasks = (page: Page) => page.getByRole('complementary', { name: '定时任务菜单' })
const main = (page: Page) => page.getByRole('main')

test('创建、筛选、编辑和暂停任务，并在同一会话查看运行结果', async ({ page }) => {
  const name = `每周简报 ${randomUUID().slice(0, 8)}`
  const prompt = '列出三个值得复习的工程实践。'
  await page.goto('/')
  await page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '定时任务', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks$/)
  await tasks(page).getByRole('button', { name: '新建任务' }).click()

  const create = page.getByRole('dialog', { name: '新建任务' })
  await expect(create.getByLabel('任务名称')).toBeFocused()
  await create.getByLabel('任务名称').fill(name)
  await create.getByLabel('任务说明').fill(prompt)
  await create.getByLabel('重复频率').selectOption('once')
  await create.getByLabel('首次运行').fill('2020-01-01T09:00')
  await create.getByRole('button', { name: '创建任务' }).click()
  await expect(create.getByRole('alert')).toHaveText('请选择未来的任务运行时间。')
  await create.getByLabel('首次运行').fill('2040-06-01T09:00')
  await create.getByLabel('重复频率').selectOption('weekly')
  await create.getByRole('button', { name: '创建任务' }).click()

  await expect(main(page).getByRole('heading', { name, exact: true })).toBeVisible()
  const taskUrl = page.url()
  expect(taskUrl).toMatch(/\/tasks\/[1-9]\d*$/)
  await expect(main(page).getByText('下次运行')).toBeVisible()
  await expect(main(page).getByRole('textbox', { name: '输入消息' })).toBeVisible()
  await main(page).getByRole('button', { name: '运行记录' }).click()
  const runs = page.getByRole('dialog', { name: '运行记录' })
  await expect(runs.getByText('这个任务还没有运行记录。')).toBeVisible()
  await runs.getByRole('button', { name: '关闭弹窗' }).click()

  let acceptedTurnId: string | undefined
  await page.route('**/api/v1/tasks/*/run', async route => {
    const accepted = await route.fetch()
    acceptedTurnId = (await accepted.json()).data.turnId
    await route.abort('connectionreset')
  }, { times: 1 })
  await main(page).getByRole('button', { name: '立即运行' }).click()
  await expect(main(page).getByRole('alert')).toHaveText('任务操作失败，请重试。')
  const feed = main(page).getByRole('region', { name: '会话消息' })
  await expect(feed.getByText('任务：' + prompt, { exact: true })).toBeVisible()
  const confirmation = page.waitForResponse(response => response.url().endsWith('/run') && response.request().method() === 'POST')
  await main(page).getByRole('button', { name: '立即运行' }).click()
  const confirmed = await confirmation
  expect(acceptedTurnId).toBeDefined()
  expect((await confirmed.json()).data.turnId).toBe(acceptedTurnId)
  await expect(main(page).getByRole('alert')).toHaveCount(0)

  await main(page).getByRole('button', { name: '运行记录' }).click()
  await expect(runs.getByText('手动运行')).toHaveCount(1)
  await expect(runs.getByText('已完成')).toBeVisible({ timeout: 10_000 })
  await runs.getByRole('button', { name: '关闭弹窗' }).click()

  await main(page).getByRole('button', { name: '任务设置' }).click()
  const edit = page.getByRole('dialog', { name: '任务设置' })
  await expect(edit.getByLabel('任务说明')).toHaveValue(prompt)
  await edit.getByLabel('任务名称').fill(name + '更新')
  await edit.getByRole('button', { name: '保存更改' }).click()
  await expect(main(page).getByRole('heading', { name: name + '更新', exact: true })).toBeVisible()
  await main(page).getByRole('button', { name: '暂停任务' }).click()
  const paused = tasks(page).getByRole('region', { name: '已暂停' })
  await expect(paused.getByRole('link', { name: new RegExp(name) })).toBeVisible()

  await tasks(page).getByRole('button', { name: '搜索定时任务' }).click()
  const search = tasks(page).getByRole('searchbox', { name: '搜索定时任务' })
  await search.fill('不会命中的任务')
  await expect(tasks(page).getByText('没有符合条件的任务')).toBeVisible()
  await search.fill(name)
  await expect(paused.getByRole('link', { name: new RegExp(name) })).toBeVisible()
  await tasks(page).getByRole('button', { name: '筛选定时任务' }).click()
  const filter = tasks(page).getByLabel('任务状态')
  await filter.selectOption('enabled')
  await expect(tasks(page).getByText('没有符合条件的任务')).toBeVisible()
  await filter.selectOption('paused')
  await expect(paused.getByRole('link', { name: new RegExp(name) })).toBeVisible()

  await page.reload()
  await expect(page).toHaveURL(taskUrl)
  await expect(feed.getByText('任务：' + prompt, { exact: true })).toBeVisible()
  await main(page).getByRole('button', { name: '恢复任务' }).click()
  await expect(main(page).getByText('下次运行')).toBeVisible()
  await expect(paused.getByRole('link', { name: new RegExp(name) })).toHaveCount(0)

  await main(page).getByRole('textbox', { name: '输入消息' }).fill('把结果简化。')
  await main(page).getByRole('button', { name: '发送', exact: true }).click()
  await expect(feed.getByText('任务：把结果简化。', { exact: true })).toBeVisible()
})

test('任务列表加载失败时可以重试并显示空状态', async ({ page }) => {
  await page.route('**/api/v1/tasks', route => route.fulfill({ status: 503 }), { times: 1 })
  await page.goto('/tasks')
  await expect(main(page).getByRole('alert')).toBeVisible()
  await page.route('**/api/v1/tasks', route => route.fulfill({ json: { success: true, data: [] } }))
  await main(page).getByRole('button', { name: '重试', exact: true }).click()
  await expect(main(page).getByRole('heading', { name: '还没有定时任务' })).toBeVisible()
  await main(page).getByRole('button', { name: '新建任务' }).click()
  const create = page.getByRole('dialog', { name: '新建任务' })
  await create.getByRole('button', { name: '取消' }).click()
  await expect(create).toBeHidden()

  await page.goto('/tasks/' + randomUUID())
  await expect(main(page).getByRole('alert')).toHaveText('没有找到这项内容')
  await tasks(page).getByRole('link', { name: '任务总览' }).click()
  await expect(main(page).getByRole('heading', { name: '还没有定时任务' })).toBeVisible()
})

test('通过旧任务链接打开详情后切换到主键链接', async ({ page, request }) => {
  const name = `旧任务链接 ${randomUUID().slice(0, 8)}`
  const created = await request.post('/api/v1/tasks', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { name, prompt: '整理工作计划。', frequency: 'daily', startAt: '2040-06-01T09:00:00.000Z', timeZone: 'UTC' },
  })
  expect(created.status()).toBe(201)
  const { data: task } = await created.json()
  const legacyId = randomUUID()
  await page.route('**/api/v1/tasks/' + legacyId, async route => {
    const response = await route.fetch({ url: new URL('/api/v1/tasks/' + task.id, route.request().url()).href })
    await route.fulfill({ response })
  })

  await page.goto('/tasks/' + legacyId)
  await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`))
  await expect(main(page).getByRole('heading', { name, exact: true })).toBeVisible()
})

test('单次任务到期后自动发送，页面无需手动刷新', async ({ page, request }) => {
  const name = `单次任务 ${randomUUID().slice(0, 8)}`
  const prompt = '输出当天的练习清单。'
  const created = await request.post('/api/v1/tasks', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { name, prompt, frequency: 'once', startAt: new Date(Date.now() + 1800).toISOString(), timeZone: 'UTC' },
  })
  expect(created.status()).toBe(201)
  const { data: task } = await created.json()
  await page.goto('/tasks/' + task.id)
  await expect(main(page).getByRole('heading', { name, exact: true })).toBeVisible()
  await expect(main(page).getByRole('region', { name: '会话消息' }).getByText('任务：' + prompt, { exact: true })).toBeVisible({ timeout: 10_000 })
  await expect(main(page).getByText('单次任务已触发')).toBeVisible({ timeout: 10_000 })
  await main(page).getByRole('button', { name: '运行记录' }).click()
  await expect(page.getByRole('dialog', { name: '运行记录' }).getByText('定时运行')).toBeVisible()
})

test.describe('移动端', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 780 } })

  test('展开任务列表并进入任务详情', async ({ page }) => {
    await page.goto('/tasks')
    await expect(tasks(page)).toBeHidden()
    await main(page).getByRole('button', { name: '展开二级菜单' }).click()
    await expect(tasks(page)).toBeVisible()
    await tasks(page).getByRole('button', { name: '新建任务' }).click()
    const create = page.getByRole('dialog', { name: '新建任务' })
    const name = `移动任务 ${randomUUID().slice(0, 8)}`
    await create.getByLabel('任务名称').fill(name)
    await create.getByLabel('任务说明').fill('写一份当天的计划。')
    await create.getByRole('button', { name: '创建任务' }).click()
    await expect(main(page).getByRole('heading', { name, exact: true })).toBeVisible()
    await expect(tasks(page)).toBeHidden()
    await expect(main(page).getByRole('button', { name: '立即运行' })).toBeInViewport()
    await expect(main(page).getByRole('textbox', { name: '输入消息' })).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  })
})
