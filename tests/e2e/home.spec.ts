import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from './fixture'

const conversationPath = /\/c\/[1-9]\d*$/
const send = (page: Page) => page.getByRole('button', { name: '发送', exact: true }).click()

test('首页一级菜单按业务分组排列，分组之间显示分隔线', async ({ page }) => {
  await page.goto('/')
  const rail = page.getByRole('navigation', { name: '一级菜单' })
  const groups = rail.getByRole('group')
  const separators = rail.getByRole('separator')
  const sections = groups.or(separators)
  const expected = [
    { name: '业务工作台', buttons: ['首页', '业务系统', '业务看板'] },
    { name: '工作执行', buttons: ['聊天', '项目', '定时任务'] },
    { name: '业务支持', buttons: ['资料空间', '专家', '插件', '实验室'] },
    { name: '账户与用量', buttons: ['Token 用量'] },
  ]
  await expect(groups).toHaveCount(expected.length)
  await expect(separators).toHaveCount(expected.length - 1)
  for (const [index, group] of expected.entries()) {
    const section = sections.nth(index * 2)
    await expect(section).toHaveRole('group')
    await expect(section).toHaveAccessibleName(group.name)
    const buttons = section.getByRole('button')
    await expect(buttons).toHaveCount(group.buttons.length)
    for (const [position, name] of group.buttons.entries()) {
      await expect(buttons.nth(position)).toHaveAccessibleName(name)
    }
    if (index > 0) {
      const separator = sections.nth(index * 2 - 1)
      await expect(separator).toHaveRole('separator')
      await expect(separator).toBeVisible()
    }
  }
})

test('首页保留独立入口，聊天一级菜单打开聊天工作区', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveTitle('业务工作台')
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/favicon.svg')
  const favicon = await page.request.get('/favicon.svg')
  expect(favicon.ok()).toBe(true)
  expect(favicon.headers()['content-type']).toBe('image/svg+xml')
  const rail = page.getByRole('navigation', { name: '一级菜单' })
  const home = rail.getByRole('button', { name: '首页', exact: true })
  const chat = rail.getByRole('button', { name: '聊天', exact: true })
  const sidebar = page.getByRole('complementary', { name: '聊天菜单' })
  const composer = page.getByRole('textbox', { name: '输入工作任务' })
  await expect(home).toHaveAttribute('aria-current', 'page')
  await expect(sidebar).toHaveCount(0)
  await expect(composer).toHaveCount(0)
  await expect(page.getByRole('button', { name: '搜索聊天', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: '打开聊天', exact: true }).click()
  await expect(page).toHaveURL(/\/chat$/)
  await expect(page).toHaveTitle('业务工作台')
  await expect(chat).toHaveAttribute('aria-current', 'page')
  await expect(sidebar).toBeVisible()
  await expect(composer).toBeVisible()
  await expect(composer).toBeFocused()
  await composer.fill('切换菜单时保留聊天草稿')
  await home.click()
  await expect(page).toHaveURL(/\/$/)
  await expect(composer).toHaveCount(0)
  await chat.click()
  await expect(page).toHaveURL(/\/chat$/)
  await expect(sidebar).toBeVisible()
  await expect(composer).toHaveValue('切换菜单时保留聊天草稿')
})

test('首发切换会话，刷新恢复并继续聊天', async ({ page }) => {
  await page.goto('/chat')
  const context = page.getByLabel('工作上下文')
  const projectChoice = context.getByRole('button', { name: '个人聊天', exact: true })
  await expect(projectChoice).toBeEnabled()
  await projectChoice.click()
  const projectPicker = page.getByRole('dialog', { name: '选择项目' })
  await expect(projectPicker.getByRole('button', { name: '个人聊天', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await projectPicker.getByRole('textbox', { name: '筛选列表' }).fill('个人聊天')
  await projectPicker.getByRole('button', { name: '个人聊天', exact: true }).click()
  const text = '整理聊天功能开发计划'
  await page.getByRole('textbox', { name: '输入工作任务' }).fill(text)
  await send(page)
  await expect(page).toHaveURL(conversationPath)
  const sidebar = page.getByRole('complementary', { name: '聊天菜单' })
  await expect(page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '聊天', exact: true }))
    .toHaveAttribute('aria-current', 'page')
  const personal = sidebar.getByRole('region', { name: '个人聊天' })
  await expect(personal.getByRole('button', { name: '个人聊天', exact: true }).locator('svg.lucide-message-square')).toBeVisible()
  const personalChat = personal.getByRole('link', { name: text, exact: true })
  await expect(personalChat).toHaveAttribute('aria-current', 'page', { timeout: 2500 })
  const personalGroup = await personal.boundingBox()
  const projectsGroup = await sidebar.getByRole('button', { name: '项目聊天', exact: true }).boundingBox()
  expect(personalGroup!.y).toBeLessThan(projectsGroup!.y)
  await expect(sidebar.getByRole('region', { name: '项目聊天' }).getByRole('button', { name: '个人聊天', exact: true })).toHaveCount(0)
  await expect(sidebar.getByRole('region', { name: '最近聊天' }).getByRole('link', { name: text })).toContainText('个人聊天')
  await expect(page.locator('header.thread-header').getByText('个人聊天', { exact: true })).toBeVisible()
  await expect(page.getByRole('article', { name: 'Codex 回复' })).toContainText('这是本地模拟回复')
  await expect(page.getByRole('button', { name: '停止生成', exact: true })).toBeHidden()
  const url = page.url()
  await page.reload()
  await expect(personalChat).toBeVisible()
  await expect(page.getByRole('article', { name: '你的消息' })).toContainText(text)
  const followUp = '列出计划的第一步'
  await page.getByRole('textbox', { name: '输入消息' }).fill(followUp)
  await send(page)
  await expect(page).toHaveURL(url)
  await expect(page.getByRole('article', { name: '你的消息' }).last()).toContainText(followUp)
  await expect(page.getByRole('article', { name: 'Codex 回复' }).last()).toContainText(followUp)
  await expect(page.getByRole('button', { name: '停止生成', exact: true })).toBeHidden()
})

test('停止生成后返回聊天工作区，从聊天搜索重开详情', async ({ page }) => {
  await page.goto('/chat')
  const text = '查找停止生成的会话'
  await page.getByRole('textbox', { name: '输入工作任务' }).fill(text)
  await send(page)
  await expect(page).toHaveURL(conversationPath)
  const url = page.url()
  const stop = page.getByRole('button', { name: '停止生成', exact: true })
  await stop.click()
  await expect(stop).toBeHidden()
  await expect.poll(async () => {
    const response = await page.request.get(url.replace('/c/', '/api/v1/conversations/'))
    return (await response.json()).data?.turns[0]?.status
  }).toBe('stopped')
  await page.getByRole('link', { name: '新聊天', exact: true }).click()
  await expect(page).toHaveURL(/\/chat$/)
  await page.getByRole('button', { name: '搜索聊天', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '搜索聊天' })
  await dialog.getByRole('textbox').fill(text)
  const result = dialog.getByRole('link', { name: text })
  await expect(result).toContainText('个人聊天')
  await result.click()
  await expect(page).toHaveURL(url)
  await expect(page.getByText(text, { exact: true }).last()).toBeVisible()
})

test('打开历史 UUID 链接后切换到数字聊天地址并继续聊天', async ({ page, request }) => {
  const text = '历史聊天链接验证'
  const created = await request.post('/api/v1/conversations', {
    headers: { 'Idempotency-Key': randomUUID() }, data: { text, providerId: 'codex' },
  })
  expect(created.status()).toBe(201)
  const { conversationId } = (await created.json()).data
  expect(conversationId).toMatch(/^[1-9]\d*$/)
  const legacyId = randomUUID()
  await page.route(`**/api/v1/conversations/${legacyId}`, async route => {
    const url = route.request().url().replace(legacyId, conversationId)
    await route.fulfill({ response: await route.fetch({ url }) })
  })
  await page.goto('/c/' + legacyId)
  await expect(page).toHaveURL(new RegExp('/c/' + conversationId + '$'))
  await expect(page.getByRole('article', { name: '你的消息' })).toContainText(text)
  await expect(page.getByRole('button', { name: '停止生成', exact: true })).toBeHidden()
  const followUp = '继续这次历史聊天'
  await page.getByRole('textbox', { name: '输入消息' }).fill(followUp)
  await send(page)
  await expect(page.getByRole('article', { name: 'Codex 回复' }).last()).toContainText(followUp)
})

test('选择项目和专家，上传资料后置顶或归档会话', async ({ page, request }) => {
  const suffix = randomUUID().slice(0, 8)
  const expertName = `记录摘要 ${suffix}`
  const created = await request.post('/api/v1/experts', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { name: expertName, code: `record-summary-${suffix}`, instruction: '归纳上传的工作记录。' },
  })
  expect(created.ok()).toBe(true)
  await page.goto('/chat')
  await page.getByRole('button', { name: '收起二级菜单' }).click()
  await expect(page.getByRole('complementary', { name: '聊天菜单' })).toBeHidden()
  await page.getByRole('button', { name: '展开二级菜单' }).click()
  await page.getByLabel('工作上下文').getByRole('button', { name: '个人聊天', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '研发协作', exact: true }).click()
  await page.getByLabel('工作上下文').getByRole('button', { name: '专家', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: expertName, exact: true }).click()
  await page.locator('input[type=file]').setInputFiles({
    name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# 工作记录'),
  })
  await expect(page.getByRole('button', { name: '移除 notes.md' })).toBeVisible()
  const title = '归纳工作记录'
  await page.getByRole('textbox', { name: '输入工作任务' }).fill(title)
  await send(page)
  await expect(page).toHaveURL(conversationPath)
  await expect(page.getByRole('article', { name: 'Codex 回复' })).toContainText('本轮已应用所选专家')
  const conversation = page.locator('header.thread-header')
  await expect(conversation).toHaveCount(1)
  const more = conversation.getByRole('button', { name: '会话更多操作', exact: true })
  await more.click()
  await conversation.getByRole('button', { name: '置顶', exact: true }).click()
  const pinned = page.getByRole('region', { name: '置顶聊天' }).getByRole('link', { name: title })
  await expect(pinned).toContainText('研发协作')
  await more.click()
  await conversation.getByRole('button', { name: '归档', exact: true }).click()
  await expect(pinned).toBeHidden()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(pinned).toBeVisible()
})

test('从项目目录右侧新建聊天，保留个人草稿并把会话归入所选项目', async ({ page }) => {
  await page.goto('/chat')
  const input = page.getByRole('textbox', { name: '输入工作任务' })
  await input.fill('个人聊天未发送的草稿')
  const sidebar = page.getByRole('complementary', { name: '聊天菜单' })
  const projects = sidebar.getByRole('button', { name: '项目聊天', exact: true })
  const folder = sidebar.getByRole('button', { name: '研发协作', exact: true })
  await expect(projects).toHaveAttribute('aria-expanded', 'true')
  await expect(folder).toHaveAttribute('aria-expanded', 'false')
  await expect(projects.locator('svg.lucide-folder')).toBeVisible()
  await expect(folder.locator('svg')).toHaveCount(1)
  await expect(folder.locator('svg.lucide-chevron-down, svg.lucide-chevron-right')).toHaveCount(0)
  await projects.click()
  await expect(projects).toHaveAttribute('aria-expanded', 'false')
  await expect(folder).toBeHidden()
  await projects.click()
  await expect(folder).toBeVisible()
  await folder.hover()
  const shortcut = page.getByRole('button', { name: '在研发协作中新建聊天' })
  await expect(shortcut).toBeVisible({ timeout: 1500 })
  await shortcut.click()
  await expect(page).toHaveURL(/\/chat\?project=[\w-]+$/)
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('')
  await expect(folder).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByLabel('工作上下文').getByRole('button', { name: '研发协作' })).toBeDisabled()
  const title = '项目目录快捷会话'
  await input.fill(title)
  await send(page)
  await expect(page).toHaveURL(conversationPath)
  await folder.click()
  await expect(folder).toHaveAttribute('aria-expanded', 'true')
  const projectFolder = sidebar.locator('.project-folder').filter({ has: page.getByRole('button', { name: '研发协作', exact: true }) })
  await expect(projectFolder.getByRole('link', { name: title, exact: true })).toBeVisible()
  const personal = sidebar.getByRole('region', { name: '个人聊天' })
  await expect(personal).toBeVisible()
  await expect(personal.getByRole('link', { name: title, exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: '新聊天', exact: true }).click()
  await expect(input).toHaveValue('个人聊天未发送的草稿')
})

test('个人聊天只用个人首屏和个人游标加载更早记录', async ({ page }) => {
  const first = {
    id: '9223372036854775807', title: '个人聊天首屏', projectId: '10001', projectName: '个人聊天', providerId: 'codex', defaultExpertId: null,
    projectKind: 'personal', pinned: false, archived: false, updatedAt: '2026-12-03T00:00:00.000Z',
  }
  const earlier = { ...first, id: '9223372036854775806', title: '更早的个人聊天', updatedAt: '2026-12-02T00:00:00.000Z' }
  const project = { ...first, id: '9223372036854775805', title: '跨项目最近会话示例', projectId: '10002', projectKind: 'project' }
  const cursor = 'personal-page-two'
  await page.route('**/api/v1/home', async route => {
    const response = await route.fetch()
    const payload = await response.json()
    payload.data.personalProject = { id: first.projectId, name: first.projectName }
    payload.data.personal = { items: [first], nextCursor: cursor }
    payload.data.recent = [project, first]
    await route.fulfill({ response, json: payload })
  })
  await page.route('**/api/v1/conversations?*', route => {
    const params = new URL(route.request().url()).searchParams
    if (params.get('view') !== 'personal' || params.get('cursor') !== cursor || params.get('limit') !== '5') return route.fallback()
    return route.fulfill({ json: { success: true, data: { items: [earlier], nextCursor: null } } })
  })

  await page.goto('/chat')
  const personal = page.getByRole('region', { name: '个人聊天' })
  const more = personal.getByRole('button', { name: '展开显示' })
  await expect(personal.getByRole('link', { name: first.title, exact: true })).toBeVisible()
  await expect(personal.getByRole('link', { name: project.title, exact: true })).toHaveCount(0)
  const recent = page.getByRole('region', { name: '最近聊天' })
  await expect(recent.getByRole('link', { name: project.title })).toContainText('项目 · 个人聊天')
  await more.click()
  await expect(personal.getByRole('link', { name: earlier.title, exact: true })).toBeVisible()
  await expect(personal.getByRole('link', { name: first.title, exact: true })).toBeVisible()
  await expect(more).toBeHidden()
})
