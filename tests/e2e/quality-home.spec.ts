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
  await page.getByRole('region', { name: '最近工作' }).getByRole('link', { name: text }).click()
  await expect(page).toHaveURL(conversation)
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
  await expect(page.getByRole('heading', { name: '质量应用' })).toBeVisible()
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
