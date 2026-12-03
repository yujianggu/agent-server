import type { Page } from '@playwright/test'
import { expect, test } from '../../../tests/e2e/fixture'

const createInput = (page: Page) => page.getByRole('textbox', { name: '输入工作任务' })
const continueInput = (page: Page) => page.getByRole('textbox', { name: '输入消息' })
const reply = (page: Page) => page.getByRole('article', { name: 'Codex 回复' })
const question = (page: Page) => page.getByRole('article', { name: '你的消息' })
const send = (page: Page) => page.getByRole('button', { name: '发送', exact: true }).click()
const composed = '这是本地模拟回复'

async function start(page: Page, text: string) {
  await page.goto('/')
  await createInput(page).fill(text)
  await send(page)
  await expect(page).toHaveURL(/\/c\/[\w-]+$/)
  await expect(reply(page).last()).toContainText(composed)
}

test('窄屏侧栏覆盖且菜单保留草稿，资料库文件可随消息提交', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 })
  await page.goto('/')
  const sidebar = page.getByRole('complementary', { name: '首页菜单' })
  await expect(sidebar).toBeHidden()
  await page.getByRole('button', { name: '拆解一个任务' }).click()
  await expect(createInput(page)).toHaveValue(/帮我拆解/)
  await page.getByRole('button', { name: '展开二级菜单' }).click()
  await expect(sidebar).toBeVisible()
  const menuBox = await sidebar.boundingBox()
  const workBox = await page.getByRole('main').boundingBox()
  expect(menuBox?.x).toBe(workBox?.x)
  await page.getByRole('button', { name: '收起二级菜单' }).click()
  await expect(createInput(page)).toHaveValue(/帮我拆解/)
  await page.getByRole('button', { name: '添加工具与附件' }).click()
  const library = page.getByRole('button', { name: '从资料库添加' })
  await expect(library).toBeInViewport()
  await library.click()
  const picker = page.getByRole('dialog', { name: '从资料库添加' })
  await picker.getByRole('textbox').fill('不存在的资料')
  await expect(picker.getByText('没有找到文件')).toBeVisible()
  await picker.getByRole('textbox').fill('notes-library')
  await picker.getByRole('button', { name: 'notes-library.md' }).click()
  await picker.getByRole('button', { name: '完成', exact: true }).click()
  await expect(page.getByRole('button', { name: '添加工具与附件' })).toBeFocused()
  await expect(page.getByRole('button', { name: '移除 notes-library.md' })).toBeVisible()
  await createInput(page).press('Enter')
  await expect(question(page)).toContainText('已附加 1 个文件')
  await expect(reply(page)).toContainText(composed)
})

test('服务端接受后浏览器丢失响应时，确认原提交并保留下一份草稿', async ({ page }) => {
  const calls: { key: string | undefined; payload: unknown }[] = []
  await page.route('**/api/v1/conversations', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    calls.push({
      key: route.request().headers()['idempotency-key'],
      payload: route.request().postDataJSON(),
    })
    if (calls.length !== 1) return route.continue()
    const accepted = await route.fetch()
    expect(accepted.status()).toBe(201)
    await route.abort('connectionreset')
  })

  await page.goto('/')
  const original = '确认响应丢失的原始任务'
  const next = '继续编辑另一份工作草稿'
  await createInput(page).fill(original)
  await send(page)
  await expect(page.getByRole('alert').filter({ hasText: '未确认提交结果' })).toBeVisible()
  await expect(createInput(page)).toHaveValue(original)
  await createInput(page).fill(next)
  await page.getByRole('button', { name: '确认原提交结果' }).click()
  await expect(page).toHaveURL(/\/c\/[\w-]+$/)
  await expect(question(page)).toHaveText(original)
  expect(calls).toHaveLength(2)
  expect(calls[0]?.key).toBeTruthy()
  expect(calls[1]).toEqual(calls[0])
  await page.getByRole('link', { name: '新聊天' }).click()
  await expect(createInput(page)).toHaveValue(next)
})

test('另一个标签页断开事件流后，使用原游标恢复完整的新回合', async ({ page, context }) => {
  await start(page, '准备多标签页会话')
  const url = page.url()
  const observer = await context.newPage()
  const eventCursors: (string | null)[] = []
  const snapshots: string[] = []
  let online = false
  observer.on('request', (request) => {
    if (request.url() === url.replace('/c/', '/api/v1/conversations/')) snapshots.push(request.url())
  })
  await observer.route('**/api/v1/conversations/*/events?*', async (route) => {
    eventCursors.push(new URL(route.request().url()).searchParams.get('after'))
    if (!online) return route.abort('internetdisconnected')
    await route.continue()
  })
  await observer.goto(url)
  await expect(observer.getByText('正在重新连接会话…')).toBeVisible()
  const followUp = '浏览器断线期间发出的追问'
  await continueInput(page).fill(followUp)
  await send(page)
  await expect(reply(page).last()).toContainText(followUp)
  await expect(question(observer)).toHaveCount(1)
  online = true
  await expect(question(observer)).toHaveCount(2)
  await expect(question(observer).last()).toContainText(followUp)
  await expect(reply(observer).last()).toContainText(composed)
  await expect(observer.getByText('正在重新连接会话…')).toBeHidden()
  expect(snapshots).toHaveLength(1)
  expect(eventCursors.length).toBeGreaterThan(1)
  expect(eventCursors.every((cursor) => cursor === eventCursors[0])).toBe(true)
  await observer.close()
})

test('聊天详情按游标加载旧消息并保留最新回复', async ({ page }) => {
  const first = '分页演示的起始任务'
  await start(page, first + '\n' + '用于查看较早内容的工作笔记\n'.repeat(16))
  await continueInput(page).fill('后续问题留在阅读位置')
  await send(page)
  await expect(reply(page)).toHaveCount(2)
  await expect(reply(page).last()).toContainText(composed)
  const apiUrl = page.url().replace('/c/', '/api/v1/conversations/')
  await page.route(apiUrl, (route) => route.continue({ url: apiUrl + '?limit=2' }))
  await page.reload()
  await expect(question(page)).toHaveCount(1)
  await expect(question(page).first()).toContainText('后续问题')
  await page.getByRole('button', { name: '加载更早消息' }).click()
  await expect(question(page)).toHaveCount(2)
  await expect(question(page).first()).toContainText(first)
  await expect(reply(page).last()).toContainText(composed)
  await expect(page.getByRole('button', { name: '加载更早消息' })).toBeHidden()
})

test('一级菜单悬停与键盘聚焦时显示名称，并区分选中状态', async ({ page }) => {
  await page.goto('/')
  const rail = page.getByRole('navigation', { name: '一级菜单' })
  const home = rail.getByRole('button', { name: '首页' })
  const expert = rail.getByRole('button', { name: '专家' })
  const usage = rail.getByRole('button', { name: 'Token 用量' })
  const tip = page.getByRole('tooltip')
  await expert.hover()
  await expect(tip).toContainText('专家', { timeout: 1500 })
  await expect(expert).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(home).toHaveAttribute('aria-current', 'page')
  const laboratory = rail.getByRole('button', { name: '实验室', exact: true })
  await expect(laboratory.locator('svg.lucide-flask-conical')).toBeVisible({ timeout: 1500 })
  await laboratory.hover()
  await expect(tip).toContainText('实验室')
  await usage.hover()
  await expect(tip).toContainText('Token 用量')
  await page.getByRole('main').hover()
  await expect(tip).toBeHidden()
  await page.keyboard.press('Tab')
  await expect(home).toBeFocused()
  await expect(tip).toHaveText('首页')
  await page.keyboard.press('Escape')
  await expect(tip).toBeHidden()
})
