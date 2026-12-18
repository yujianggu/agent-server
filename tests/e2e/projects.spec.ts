import { randomUUID } from 'node:crypto'
import type { ConversationDetail, Expert } from '@agent-server/protocol'
import { expect, test, type Page } from './fixture'
import { mockEmptyManagedPluginInstallations, seedInstalledDirectory } from './plugin-fixture'

const projectPath = /\/projects\/[1-9]\d*$/
const conversationPath = /\/c\/[\w-]+$/
const menu = (page: Page) => page.getByRole('complementary', { name: '项目菜单' })
const main = (page: Page) => page.getByRole('main')
const detailTabs = (page: Page) => main(page).getByRole('navigation', { name: '项目详情' })
const openTab = (page: Page, name: string) => detailTabs(page).getByRole('link', { name, exact: true }).click()
const projectCard = (page: Page, name: string) => main(page).getByRole('link', { name, exact: true })

test('全部项目的选中和悬停背景覆盖右侧新建图标', async ({ page }) => {
  await page.goto('/projects')
  const sidebar = menu(page)
  const all = sidebar.getByRole('link', { name: '全部项目', exact: true })
  const row = all.locator('..')
  const create = row.getByRole('button', { name: '新建项目', exact: true })
  await expect(all).toHaveAttribute('aria-current', 'page')
  await expect(row).toHaveCSS('background-color', 'rgb(224, 232, 228)')
  await sidebar.getByRole('link', { name: '置顶项目', exact: true }).click()
  await create.hover()
  await expect(row).toHaveCSS('background-color', 'rgb(238, 239, 238)')
  await expect(create).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await create.click()
  await expect(page.getByRole('dialog', { name: '创建项目' })).toBeVisible()
})

async function openCreateProject(page: Page) {
  await page.goto('/')
  await page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '项目', exact: true }).click()
  await expect(main(page).getByRole('heading', { name: '全部项目', exact: true })).toBeVisible()
  const directory = menu(page).getByRole('region', { name: '全部项目列表', exact: true })
  const newProject = directory.getByRole('button', { name: '新建项目', exact: true })
  await expect(newProject).toBeVisible()
  await newProject.click()
  return page.getByRole('dialog', { name: '创建项目', exact: true })
}

async function createProject(page: Page, name: string, description: string, options: { checkRequirements?: boolean; icon?: string } = {}) {
  const dialog = await openCreateProject(page)
  const projectName = dialog.getByRole('textbox', { name: '项目名称' })
  const projectDescription = dialog.getByRole('textbox', { name: '项目描述' })
  const create = dialog.getByRole('button', { name: /^(创建项目|创建)$/ })
  await expect(projectName).toBeFocused()
  if (options.checkRequirements) {
    if (await create.isEnabled()) await create.click()
    await expect(dialog).toBeVisible()
    await projectName.fill(name)
    if (await create.isEnabled()) await create.click()
    await expect(dialog).toBeVisible()
    await expect(page).toHaveURL(/\/projects$/)
  }
  await projectName.fill(name)
  await projectDescription.fill(description)
  if (options.icon) {
    await dialog.getByRole('button', { name: '更换项目图标' }).click()
    await dialog.getByRole('group', { name: '项目图标' }).getByRole('button', { name: options.icon, exact: true }).click()
  }
  await create.click()
  await expect(page).toHaveURL(projectPath)
  await expect(main(page).getByRole('heading', { name, exact: true })).toBeVisible()
  return page.url()
}

test('全部项目显示可打开的项目卡片，并按名称和描述实时搜索', async ({ page }) => {
  const name = `Apollo ${randomUUID().slice(0, 8)}`
  const description = '跟踪季度发布进度'
  const url = await createProject(page, name, description, { icon: '火箭' })
  await menu(page).getByRole('link', { name: '全部项目', exact: true }).click()

  const search = main(page).getByRole('searchbox', { name: '搜索项目' })
  const card = projectCard(page, name)
  const other = projectCard(page, '研发协作')
  await expect(card).toContainText(description)
  await expect(card.locator('.lucide-rocket')).toBeVisible()
  await expect(other).toBeVisible()

  await search.fill('  APOLLO  ')
  await expect(card).toBeVisible()
  await expect(other).toHaveCount(0)
  await expect(menu(page).getByRole('link', { name: '研发协作', exact: true })).toBeVisible()

  await search.fill('季度发布')
  await expect(card).toBeVisible()
  await expect(other).toHaveCount(0)
  await search.fill('没有匹配的关键字')
  await expect(main(page).getByRole('status')).toHaveText('未找到匹配的项目')
  await expect(card).toHaveCount(0)

  await search.clear()
  await expect(other).toBeVisible()
  await card.click()
  await expect(page).toHaveURL(url)
  await expect(main(page).getByRole('heading', { name, exact: true })).toBeVisible()
})

test('项目卡片列表加载失败后可以重试，并显示空列表状态', async ({ page }) => {
  const endpoint = '**/api/v1/projects'
  await page.route(endpoint, route => route.fulfill({ status: 503 }))
  await page.goto('/projects')
  const error = main(page).getByRole('alert')
  await expect(error).toContainText('请求失败')
  await page.unroute(endpoint)
  await page.route(endpoint, route => route.fulfill({ json: { success: true, data: [] } }))
  await error.getByRole('button', { name: '重试' }).click()
  await expect(main(page).getByRole('status')).toHaveText('还没有项目')
})

test('项目详情显示安装标签和空状态，旧成员链接打开基本信息', async ({ page }) => {
  await page.route('**/api/v1/experts', route => route.fulfill({ json: { success: true, data: [] } }))
  await mockEmptyManagedPluginInstallations(page)
  await page.route(url => url.pathname === '/api/v1/skills/installations',
    route => route.fulfill({ json: { success: true, data: { items: [] } } }))
  const url = await createProject(page, `安装标签 ${randomUUID().slice(0, 8)}`, '验证项目详情标签')
  await expect(detailTabs(page).getByRole('link')).toHaveText(['基本信息', '聊天信息', '项目资料', '已装技能', '已装插件', '已装专家'])
  await openTab(page, '已装技能')
  await expect(page).toHaveURL(url + '?tab=skills')
  await expect(main(page).getByText('当前项目还没有生效的技能。')).toBeVisible()
  await openTab(page, '已装插件')
  await expect(page).toHaveURL(url + '?tab=plugins')
  await expect(main(page).getByText('当前项目还没有生效的插件。')).toBeVisible()
  await openTab(page, '已装专家')
  await expect(page).toHaveURL(url + '?tab=experts')
  await expect(main(page).getByText('当前账号还没有已安装的专家。')).toBeVisible()
  await page.goto(url + '?tab=members')
  await expect(detailTabs(page).getByRole('link', { name: '基本信息' })).toHaveAttribute('aria-current', 'page')
  await expect(main(page).getByRole('heading', { name: '项目描述' })).toBeVisible()
})

test('项目详情单列浏览器插件和账号安装的专家，专家列表加载失败后可重试', async ({ page, request }) => {
  await seedInstalledDirectory(page, request, { plugins: ['github'] })
  await mockEmptyManagedPluginInstallations(page)

  const installed: Expert = {
    id: '1201', code: 'market-installed', name: '已安装的巡检专家', icon: 'graduation-cap',
    description: '检查巡检记录', category: '', skillIds: [], pluginIds: [], enabled: false,
    builtin: false, pinned: false, canManage: false, folderId: null, version: 2, installedVersion: 1, source: 'shared',
  }
  const own: Expert = { ...installed, id: '1202', code: 'own-expert', name: '自建专家', installedVersion: null, source: 'owner', canManage: true }
  const url = await createProject(page, `查看安装 ${randomUUID().slice(0, 8)}`, '查看账号安装记录')
  await page.goto(url + '?tab=plugins')
  const plugins = main(page).getByRole('region', { name: '本地记录' })
  await expect(plugins.getByRole('listitem')).toHaveCount(1)
  await expect(plugins.getByText('GitHub', { exact: true })).toBeVisible()

  const endpoint = '**/api/v1/experts'
  await page.route(endpoint, route => route.fulfill({ status: 503 }))
  await openTab(page, '已装专家')
  const experts = main(page).getByRole('region', { name: '当前账号已安装的专家' })
  await expect(experts.getByRole('alert')).toContainText('请求失败')
  await page.unroute(endpoint)
  await page.route(endpoint, route => route.fulfill({ json: { success: true, data: [installed, own] } }))
  await experts.getByRole('button', { name: '重试' }).click()
  await expect(experts.getByRole('listitem')).toHaveCount(1)
  await expect(experts.getByRole('link', { name: installed.name })).toHaveAttribute('href', '/experts/' + installed.id)
  await expect(experts.getByText('已停用', { exact: true })).toBeVisible()
})

test('创建者取消移除可保留项目，确认移除后可重建同名项目', async ({ page }) => {
  const name = `移除验证 ${randomUUID().slice(0, 8)}`
  const originalUrl = await createProject(page, name, '首次创建的项目')
  const remove = main(page).getByRole('button', { name: '移除项目', exact: true })
  const dialog = page.getByRole('dialog', { name: '移除项目', exact: true })
  const directory = menu(page).getByRole('region', { name: '全部项目列表' })
  const projectLink = directory.getByRole('link', { name, exact: true })

  await remove.click()
  await expect(dialog).toContainText(`「${name}」将从你的项目列表中移除。`)
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(originalUrl)
  await expect(projectLink).toBeVisible()

  await remove.click()
  const confirm = dialog.getByRole('button', { name: '确认移除', exact: true })
  const projectEndpoint = `**/api/v1${new URL(originalUrl).pathname}`
  await page.route(projectEndpoint, route => route.request().method() === 'DELETE'
    ? route.fulfill({ status: 503 })
    : route.continue())
  await confirm.click()
  await expect(dialog.getByRole('alert')).toContainText(/失败|重试/)
  await expect(confirm).toBeEnabled()
  await expect(page).toHaveURL(originalUrl)
  await page.unroute(projectEndpoint)
  await confirm.click()
  await expect(page).toHaveURL(/\/projects$/)
  await expect(main(page).getByRole('heading', { name: '全部项目', exact: true })).toBeVisible()
  await expect(projectLink).toHaveCount(0)
  await expect(projectCard(page, name)).toHaveCount(0)
  await page.reload()
  await expect(directory.getByRole('link', { name: '研发协作', exact: true })).toBeVisible()
  await expect(projectLink).toHaveCount(0)
  await page.goBack()
  await expect(page).not.toHaveURL(originalUrl)

  const replacementUrl = await createProject(page, name, '重建后的项目')
  expect(replacementUrl).not.toBe(originalUrl)
  await expect(main(page).getByText('重建后的项目', { exact: true })).toBeVisible()
})

test('移除项目后保留聊天草稿并要求明确选择新的归属', async ({ page }) => {
  const name = `草稿项目 ${randomUUID().slice(0, 8)}`
  const url = await createProject(page, name, '验证项目移除时保留草稿归属')
  const rail = page.getByRole('navigation', { name: '一级菜单' })
  const chat = rail.getByRole('button', { name: '聊天', exact: true })
  const projects = rail.getByRole('button', { name: '项目', exact: true })
  const context = page.getByLabel('工作上下文')
  const picker = page.getByRole('dialog', { name: '选择项目', exact: true })
  const input = page.getByRole('textbox', { name: '输入工作任务' })
  const send = page.getByRole('button', { name: '发送', exact: true })
  const draft = '项目原始草稿，归属由我确认'

  await chat.click()
  await context.getByRole('button', { name: '个人聊天', exact: true }).click()
  await picker.getByRole('button', { name, exact: true }).click()
  await input.fill(draft)
  await expect(send).toBeEnabled()

  await projects.click()
  await expect(page).toHaveURL(url)
  await main(page).getByRole('button', { name: '移除项目', exact: true }).click()
  await page.getByRole('dialog', { name: '移除项目', exact: true }).getByRole('button', { name: '确认移除' }).click()
  await expect(page).toHaveURL(/\/projects$/)

  await chat.click()
  await expect(input).toHaveValue(draft)
  await expect(main(page).getByRole('alert')).toHaveText('所选项目已不可用，草稿已保留。请重新选择聊天归属。')
  await expect(send).toBeDisabled()
  await input.press('Enter')
  await expect(page).toHaveURL('/chat')

  await context.getByRole('button', { name: '项目不可用', exact: true }).click()
  await picker.getByRole('button', { name: '个人聊天', exact: true }).click()
  await expect(input).toHaveValue(draft)
  await expect(send).toBeEnabled()
})

test('移除项目后可查阅历史并停止仍在运行的回合', async ({ page }) => {
  const name = `历史项目 ${randomUUID().slice(0, 8)}`
  const projectUrl = await createProject(page, name, '验证只读聊天历史')
  const projectId = projectUrl.split('/').at(-1)
  const projectQuery = `?project=${projectId}`
  await page.goto('/' + projectQuery)
  await expect(page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '聊天', exact: true }))
    .toHaveAttribute('aria-current', 'page')
  await expect(page.getByLabel('工作上下文').getByRole('button', { name, exact: true })).toBeVisible()
  await page.goto(projectUrl)
  const originalMessage = '这条历史仍应可以查看'
  await main(page).getByText('在项目中开始对话', { exact: true }).click()
  await expect(page).toHaveURL('/chat' + projectQuery)
  await page.getByRole('textbox', { name: '输入工作任务' }).fill(originalMessage)
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page).toHaveURL(conversationPath)
  await expect(page.getByRole('article', { name: 'Codex 回复' })).toContainText('这是本地模拟回复')
  const conversationUrl = page.url()

  await page.goto(projectUrl)
  await main(page).getByRole('button', { name: '移除项目', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '移除项目', exact: true })
  await expect(dialog).toContainText('历史聊天将转为只读')
  await dialog.getByRole('button', { name: '确认移除' }).click()
  await expect(page).toHaveURL(/\/projects$/)

  const conversationId = new URL(conversationUrl).pathname.split('/').at(-1)
  let stillActive = true
  await page.route(`**/api/v1/conversations/${conversationId}`, async (route) => {
    const response = await route.fetch()
    const body = await response.json() as { data: ConversationDetail }
    const turns: ConversationDetail['turns'] = body.data.turns.map((turn) => stillActive
      ? { ...turn, status: 'running', errorCode: null, outcome: null }
      : { ...turn, status: 'failed', errorCode: 'PROVIDER_THREAD_SCOPE_MISMATCH' })
    const activeTurn = stillActive ? turns.at(-1) ?? null : null
    await route.fulfill({ response, json: { ...body, data: { ...body.data, turns, activeTurn } } })
  })
  await page.goto(conversationUrl)
  await expect(page.getByRole('article', { name: '你的消息' })).toContainText(originalMessage)
  await expect(page.getByRole('article', { name: 'Codex 回复' })).toContainText('这是本地模拟回复')
  await expect(main(page).getByText('此会话仅供查阅。请新建聊天继续。', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '发送', exact: true })).toHaveCount(0)

  const stop = page.getByRole('button', { name: '停止生成', exact: true })
  await expect(stop).toBeEnabled()
  const stopped = page.waitForResponse((response) => response.request().method() === 'POST' &&
    response.url().includes(`/conversations/${conversationId}/turns/`) && response.url().endsWith('/stop'))
  stillActive = false
  await stop.click()
  expect((await stopped).ok()).toBe(true)
  await expect(stop).toHaveCount(0)
  await expect(main(page).getByText('此会话的工作目录与原线程不一致。请新建聊天继续。', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '重试本轮', exact: true })).toHaveCount(0)
})

test('从全部和置顶侧栏移除其他项目时保留当前项目详情', async ({ page }) => {
  const name = `侧栏移除 ${randomUUID().slice(0, 8)}`
  await createProject(page, name, '从侧栏操作的非当前项目')
  await main(page).getByRole('button', { name: '置顶项目', exact: true }).click()
  const directory = menu(page).getByRole('region', { name: '全部项目列表' })
  const pinned = menu(page).getByRole('region', { name: '置顶项目列表' })
  const directoryLink = directory.getByRole('link', { name, exact: true })
  const pinnedLink = pinned.getByRole('link', { name, exact: true })
  await expect(pinnedLink).toBeVisible()
  await directory.getByRole('link', { name: '研发协作', exact: true }).click()
  const currentHeading = main(page).getByRole('heading', { name: '研发协作', exact: true })
  await expect(currentHeading).toBeVisible()
  await openTab(page, '已装插件')
  await expect(page).toHaveURL(/\?tab=plugins$/)
  const currentUrl = page.url()

  const remove = { name: `移除项目 ${name}`, exact: true }
  const dialog = page.getByRole('dialog', { name: '移除项目', exact: true })
  await directoryLink.hover()
  await directory.getByRole('button', remove).click()
  await expect(dialog).toContainText(name)
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(currentUrl)
  await expect(directoryLink).toBeVisible()
  await expect(pinnedLink).toBeVisible()

  await pinnedLink.hover()
  await pinned.getByRole('button', remove).click()
  await expect(dialog).toContainText(name)
  await dialog.getByRole('button', { name: '确认移除', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(directoryLink).toHaveCount(0)
  await expect(pinnedLink).toHaveCount(0)
  await expect(page).toHaveURL(currentUrl)
  await expect(currentHeading).toBeVisible()
})

test('同一用户创建同名项目时保留描述，改名后可重新提交', async ({ page }) => {
  const name = `评审项目 ${randomUUID().slice(0, 8)}`
  await createProject(page, name, '已有项目的说明')
  const dialog = await openCreateProject(page)
  const nameInput = dialog.getByRole('textbox', { name: '项目名称' })
  const descriptionInput = dialog.getByRole('textbox', { name: '项目描述' })
  const submit = dialog.getByRole('button', { name: '创建项目', exact: true })
  const description = '改名后保留这份项目说明'
  await nameInput.fill(name)
  await descriptionInput.fill(description)
  await submit.click()
  await expect(dialog.getByRole('alert')).toContainText(/同名|已存在|已使用/)
  await expect(descriptionInput).toHaveValue(description)

  const renamed = `${name} 二期`
  await nameInput.fill(renamed)
  await submit.click()
  await expect(page).toHaveURL(projectPath)
  await expect(main(page).getByRole('heading', { name: renamed, exact: true })).toBeVisible()
  await expect(main(page).getByText(description, { exact: true })).toBeVisible()
})

test('项目名称含有目录分隔符时即时提示，修正后提示消失', async ({ page }) => {
  const dialog = await openCreateProject(page)
  const nameInput = dialog.getByRole('textbox', { name: '项目名称' })
  const error = dialog.getByRole('alert')
  await nameInput.fill('研发/测试')
  await expect(error).toContainText(/目录|名称/)
  await nameInput.fill('研发测试')
  await expect(error).toBeHidden()
})

test('新建项目的图标选择器悬浮展示，支持按 Esc、点击输入框和选择图标收起', async ({ page }) => {
  const dialog = await openCreateProject(page)
  const trigger = dialog.getByRole('button', { name: '更换项目图标' })
  const options = dialog.getByRole('group', { name: '项目图标' })
  const name = dialog.getByRole('textbox', { name: '项目名称' })
  const description = dialog.getByRole('textbox', { name: '项目描述' })
  await expect(name).toBeFocused()
  const descriptionTop = () => description.evaluate(element => element.getBoundingClientRect().top)
  const initialTop = await descriptionTop()

  await trigger.click()
  await expect(options).toBeVisible()
  expect(await descriptionTop()).toBeCloseTo(initialTop, 0)
  const rocket = options.getByRole('button', { name: '火箭' })
  await rocket.focus()
  await page.keyboard.press('Escape')
  await expect(options).toBeHidden()
  await expect(trigger).toBeFocused()

  await trigger.click()
  await expect(options).toBeVisible()
  await name.click()
  await expect(options).toBeHidden()
  await expect(name).toBeFocused()

  await trigger.click()
  await rocket.click()
  await expect(options).toBeHidden()
  await expect(trigger.locator('.lucide-rocket')).toBeVisible()
})

test('从聊天新建项目，在侧栏就地置顶和取消置顶，项目详情同步更新', async ({ page }) => {
  const name = `质量项目 ${randomUUID().slice(0, 8)}`
  const description = '质量检查的项目说明'
  const url = await createProject(page, name, description, { checkRequirements: true, icon: '火箭' })
  await expect(main(page).locator('.project-title .lucide-rocket')).toBeVisible()
  await expect(main(page).getByText(description, { exact: true })).toBeVisible()
  await openTab(page, '聊天信息')
  const chatsUrl = url + '?tab=chats'
  await expect(page).toHaveURL(chatsUrl)

  const rail = page.getByRole('navigation', { name: '一级菜单' })
  await rail.getByRole('button', { name: '聊天', exact: true }).click()
  const chatProject = page.getByRole('complementary', { name: '聊天菜单' }).getByRole('button', { name, exact: true })
  await expect(chatProject.locator('.lucide-rocket')).toBeVisible()
  await page.getByLabel('工作上下文').getByRole('button', { name: '个人聊天', exact: true }).click()
  const projectOption = page.getByRole('dialog', { name: '选择项目' }).getByRole('button', { name, exact: true })
  await expect(projectOption.locator('.lucide-rocket')).toBeVisible()
  await projectOption.click()
  await expect(page.getByLabel('工作上下文').getByRole('button', { name, exact: true }).locator('.lucide-rocket')).toBeVisible()
  await rail.getByRole('button', { name: '项目', exact: true }).click()
  await expect(page).toHaveURL(chatsUrl)

  const pinnedGroup = menu(page).getByRole('region', { name: '置顶项目列表' })
  const allGroup = menu(page).getByRole('region', { name: '全部项目列表' })
  const shortcut = pinnedGroup.getByRole('link', { name, exact: true })
  const directoryLink = allGroup.getByRole('link', { name, exact: true })
  const pin = allGroup.getByRole('button', { name: `置顶 ${name}`, exact: true })
  await directoryLink.hover()
  await expect(pin).toBeVisible()
  await expect(pin).toHaveCSS('opacity', '1')
  const removeButton = { name: `移除项目 ${name}`, exact: true }
  const remove = allGroup.getByRole('button', removeButton)
  await expect(remove).toBeVisible()
  const removeRight = await remove.evaluate(button => button.getBoundingClientRect().right)
  const pinLeft = await pin.evaluate(button => button.getBoundingClientRect().left)
  expect(removeRight).toBeLessThanOrEqual(pinLeft)
  await expect(main(page).getByRole('button', { name: '置顶项目', exact: true })).toBeVisible()
  const projectReads = /\/api\/v1\/projects(?:\/[1-9]\d*)?$/
  await page.route(projectReads, (route) => route.fulfill({ status: 503 }))
  await pin.click()
  await expect(shortcut).toBeVisible()
  await expect(directoryLink).toBeVisible()
  await expect(main(page).getByRole('button', { name: /^取消置顶(项目)?$/ })).toBeVisible()
  await expect(page).toHaveURL(chatsUrl)
  await page.unroute(projectReads)
  await menu(page).getByRole('link', { name: '置顶项目', exact: true }).click()
  await expect(page).toHaveURL(/\/projects\/pinned$/)
  await page.reload()
  await expect(main(page).getByRole('heading', { name: '置顶项目', exact: true })).toBeVisible()
  await expect(shortcut.locator('.lucide-rocket')).toBeVisible()
  await expect(directoryLink.locator('.lucide-rocket')).toBeVisible()
  await expect(main(page).getByRole('link', { name: new RegExp(name) })).toHaveCount(0)
  await shortcut.click()
  await expect(page).toHaveURL(url)
  await main(page).getByRole('heading', { name, exact: true }).hover()
  await shortcut.focus()
  await page.keyboard.press('Tab')
  await expect(pinnedGroup.getByRole('button', removeButton)).toBeFocused()
  await page.keyboard.press('Tab')
  const unpin = pinnedGroup.getByRole('button', { name: `取消置顶 ${name}`, exact: true })
  await expect(unpin).toBeFocused()
  await expect(unpin).toHaveCSS('opacity', '1')
  await page.keyboard.press('Enter')
  await expect(shortcut).toBeHidden()
  await expect(directoryLink).toBeFocused()
  await expect(main(page).getByRole('button', { name: /^置顶(项目)?$/ })).toBeVisible()
  await expect(page).toHaveURL(url)
  await menu(page).getByRole('link', { name: '全部项目', exact: true }).click()
  await expect(main(page).getByRole('heading', { name: '全部项目', exact: true })).toBeVisible()
  await expect(projectCard(page, name)).toBeVisible()
  await directoryLink.click()
  await expect(page).toHaveURL(url)
})

test.describe('触屏项目菜单', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 720 } })

  test('可在侧栏直接置顶、取消置顶并进入详情', async ({ page }) => {
    await page.goto('/projects')
    await expect(menu(page)).toBeHidden()
    const header = main(page).locator('.project-page-header')
    const headerTop = () => header.evaluate(element => element.getBoundingClientRect().top)
    const listHeaderTop = await headerTop()
    await expect(projectCard(page, '研发协作')).toBeVisible()
    await main(page).getByRole('button', { name: '展开二级菜单', exact: true }).tap()
    await menu(page).getByRole('link', { name: '置顶项目', exact: true }).click()
    await expect(page).toHaveURL(/\/projects\/pinned$/)
    await menu(page).getByRole('link', { name: '全部项目', exact: true }).click()
    await expect(page).toHaveURL(/\/projects$/)

    const allGroup = menu(page).getByRole('region', { name: '全部项目列表' })
    const pinnedGroup = menu(page).getByRole('region', { name: '置顶项目列表' })
    const pin = allGroup.getByRole('button', { name: '置顶 研发协作', exact: true })
    const unpin = pinnedGroup.getByRole('button', { name: '取消置顶 研发协作', exact: true })
    await expect(pin).toBeVisible()
    await pin.tap()
    await expect(unpin).toBeVisible()
    await unpin.tap()
    await expect(pin).toBeVisible()
    await expect(page).toHaveURL(/\/projects$/)

    const project = allGroup.getByRole('link', { name: '研发协作', exact: true })
    await project.tap()
    await expect(page).toHaveURL(projectPath)
    await expect(main(page).getByRole('heading', { name: '研发协作', exact: true })).toBeVisible()
    await expect(menu(page)).toBeHidden()
    await expect(main(page)).toBeFocused()
    await expect(main(page).getByRole('link', { name: '返回列表', exact: true })).toHaveCount(0)
    expect(await headerTop()).toBe(listHeaderTop)
    await main(page).getByRole('button', { name: '展开二级菜单', exact: true }).tap()
    await menu(page).getByRole('link', { name: '全部项目', exact: true }).tap()
    await expect(page).toHaveURL(/\/projects$/)
    await expect(project).toBeVisible()
    await menu(page).getByRole('button', { name: '收起二级菜单', exact: true }).tap()
    await projectCard(page, '研发协作').tap()
    await expect(page).toHaveURL(projectPath)
    await expect(main(page)).toBeFocused()
  })
})

test('从项目发起聊天，继续旧会话后更新最近讨论与排序', async ({ page }) => {
  const suffix = randomUUID().slice(0, 8)
  const name = `讨论项目 ${suffix}`
  const projectUrl = await createProject(page, name, '管理项目相关的工作会话', { icon: '芯片' })
  const first = `检查项目里程碑 ${suffix}`
  const second = `对照交付标准 ${suffix}`
  const followUp = `本周优先完成什么 ${suffix}`

  async function startProjectChat(text: string) {
    await main(page).getByText('在项目中开始对话', { exact: true }).click()
    const input = page.getByRole('textbox', { name: '输入工作任务' })
    await expect(input).toBeFocused()
    await expect(page.getByLabel('工作上下文').getByRole('button', { name, exact: true })).toBeVisible()
    await input.fill(text)
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page).toHaveURL(conversationPath)
    await expect(page.locator('.thread-identity .lucide-cpu')).toBeVisible()
    await expect(page.getByRole('article', { name: 'Codex 回复' })).toContainText('这是本地模拟回复')
    return page.url()
  }

  const firstUrl = await startProjectChat(first)
  await page.goto(projectUrl)
  await expect(main(page).getByRole('link', { name: new RegExp(first) })).toBeVisible()
  await openTab(page, '聊天信息')
  await expect(page).toHaveURL(projectUrl + '?tab=chats')
  await startProjectChat(second)
  await page.goto(projectUrl + '?tab=chats')
  const chatLinks = main(page).getByRole('link', { name: new RegExp(`${first}|${second}`) })
  await expect(chatLinks.first()).toContainText(second)
  await expect(main(page).getByText('Codex', { exact: true }).first()).toBeVisible()
  await chatLinks.filter({ hasText: first }).click()
  await expect(page).toHaveURL(firstUrl)
  await page.getByRole('textbox', { name: '输入消息' }).fill(followUp)
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByRole('article', { name: 'Codex 回复' }).last()).toContainText(followUp)

  await page.goto(projectUrl)
  await expect(main(page).getByRole('link', { name: new RegExp(first) })).toBeVisible()
  await expect(main(page).getByText(followUp, { exact: true })).toBeVisible()
  await openTab(page, '聊天信息')
  await expect(chatLinks.first()).toContainText(first)
})

test('关联资料后刷新可预览，并可生成待发送的项目提问草稿', async ({ page }) => {
  const name = `资料项目 ${randomUUID().slice(0, 8)}`
  const url = await createProject(page, name, '在项目中引用同一份资料')
  const filename = 'notes-library.md'
  await openTab(page, '项目资料')
  await expect(page).toHaveURL(url + '?tab=files')
  await main(page).getByRole('button', { name: '关联资料', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '关联项目资料', exact: true })
  await picker.getByRole('button', { name: filename, exact: true }).click()
  await expect(picker).toBeHidden()
  await page.reload()
  const file = main(page).getByRole('button', { name: filename, exact: true })
  await expect(file).toHaveCount(1)
  await file.click()
  const preview = page.getByRole('dialog', { name: filename, exact: true })
  await expect(preview.getByText(/这份文本用于验证从资料库选择文件/)).toBeVisible()
  await preview.getByRole('button', { name: '围绕此资料提问', exact: true }).click()

  const input = page.getByRole('textbox', { name: '输入工作任务' })
  await expect(input).toBeFocused()
  const draft = await input.inputValue()
  for (const text of [name, filename, '这份文本用于验证从资料库选择文件']) expect(draft).toContain(text)
  await expect(page.getByRole('button', { name: `移除 ${filename}` })).toBeVisible()
  await expect(page).not.toHaveURL(conversationPath)
  await input.fill('请总结这份资料')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page).toHaveURL(conversationPath)
  await expect(page.getByRole('article', { name: '你的消息' })).toContainText('已附加 1 个文件')
})

test('项目关联资料空间条目并按选中的版本发送提问', async ({ page, request }) => {
  const suffix = randomUUID().slice(0, 8)
  const name = `巡检报告 ${suffix}.md`
  const text = `巡检记录正文 ${suffix}`
  const sources = await request.get('/api/v1/library/sources')
  expect(sources.ok()).toBe(true)
  const { data } = await sources.json() as { data: { kind: string; id: string }[] }
  const source = data.find(({ kind }) => kind === 'model')
  expect(source).toBeDefined()
  const uploaded = await request.post('/api/v1/library/files', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { kind: 'upload', sourceId: source!.id, name, contentBase64: Buffer.from(text).toString('base64') },
  })
  expect(uploaded.status()).toBe(201)
  const { data: { id, versionId } } = await uploaded.json() as { data: { id: string; versionId: string } }

  const url = await createProject(page, `巡检项目 ${suffix}`, '在项目聊天中引用资料的版本')
  await openTab(page, '项目资料')
  await main(page).getByRole('button', { name: '关联资料', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '关联项目资料', exact: true })
  await picker.getByRole('textbox', { name: '搜索资料' }).fill(name)
  const linked = page.waitForRequest((resource) => resource.url().endsWith('/files') && resource.method() === 'POST')
  await picker.getByRole('button', { name, exact: true }).click()
  expect((await linked).postDataJSON()).toEqual({ fileId: id })
  await expect(picker).toBeHidden()
  await page.goto(url + '?tab=files')
  await main(page).getByRole('button', { name, exact: true }).click()
  const preview = page.getByRole('dialog', { name, exact: true })
  await expect(preview.getByText(text, { exact: true })).toBeVisible()
  await preview.getByRole('button', { name: '围绕此资料提问', exact: true }).click()

  const input = page.getByRole('textbox', { name: '输入工作任务' })
  await expect(input).toHaveValue('')
  await expect(page.getByRole('button', { name: `移除 ${name}` })).toBeVisible()
  const question = '本次巡检的重点是什么？'
  await input.fill(question)
  const sent = page.waitForRequest((resource) => resource.url().endsWith('/conversations') && resource.method() === 'POST')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  expect((await sent).postDataJSON()).toMatchObject({ text: question, fileRefs: [{ kind: 'library-version', id: versionId }] })
  await expect(page).toHaveURL(conversationPath)
  await expect(page.getByRole('article', { name: '你的消息' })).toContainText('已附加 1 个文件')
  const reply = page.getByRole('article', { name: 'Codex 回复' })
  await expect(reply).toContainText(text)
  await expect(reply).toContainText('这是本地模拟回复')
})
