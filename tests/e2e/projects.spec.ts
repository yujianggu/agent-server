import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from './fixture'

const projectPath = /\/projects\/[\w-]+$/
const conversationPath = /\/c\/[\w-]+$/
const menu = (page: Page) => page.getByRole('complementary', { name: '项目菜单' })
const main = (page: Page) => page.getByRole('main')
const openTab = (page: Page, name: string) => main(page).getByText(name, { exact: true }).click()

async function openCreateProject(page: Page) {
  await page.goto('/')
  await page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '项目', exact: true }).click()
  await expect(main(page).getByRole('heading', { name: '全部项目', exact: true })).toBeVisible()
  await menu(page).getByRole('button', { name: '新建项目', exact: true }).click()
  return page.getByRole('dialog', { name: '创建项目', exact: true })
}

async function createProject(page: Page, name: string, description: string, checkRequirements = false) {
  const dialog = await openCreateProject(page)
  const projectName = dialog.getByRole('textbox', { name: '项目名称' })
  const projectDescription = dialog.getByRole('textbox', { name: '项目描述' })
  const create = dialog.getByRole('button', { name: /^(创建项目|创建)$/ })
  await expect(projectName).toBeFocused()
  if (checkRequirements) {
    if (await create.isEnabled()) await create.click()
    await expect(dialog).toBeVisible()
    await projectName.fill(name)
    if (await create.isEnabled()) await create.click()
    await expect(dialog).toBeVisible()
    await expect(page).toHaveURL(/\/projects$/)
  }
  await projectName.fill(name)
  await projectDescription.fill(description)
  await create.click()
  await expect(page).toHaveURL(projectPath)
  await expect(main(page).getByRole('heading', { name, exact: true })).toBeVisible()
  return page.url()
}

test('从首页新建项目，在侧栏就地置顶和取消置顶，项目详情同步更新', async ({ page }) => {
  const name = `质量项目 ${randomUUID().slice(0, 8)}`
  const description = '质量检查的项目说明'
  const url = await createProject(page, name, description, true)
  await expect(main(page).getByText(description, { exact: true })).toBeVisible()
  await openTab(page, '项目成员')
  await expect(page).toHaveURL(url + '?tab=members')
  await expect(main(page).getByText('当前用户', { exact: true })).toBeVisible()
  await expect(main(page).getByText('创建者', { exact: true })).toBeVisible()

  const rail = page.getByRole('navigation', { name: '一级菜单' })
  await rail.getByRole('button', { name: '首页', exact: true }).click()
  await page.getByLabel('工作上下文').getByRole('button', { name: '选择项目' }).click()
  await page.getByRole('dialog', { name: '选择项目' }).getByRole('button', { name, exact: true }).click()
  await expect(page.getByLabel('工作上下文').getByRole('button', { name, exact: true })).toBeVisible()
  await rail.getByRole('button', { name: '项目', exact: true }).click()
  const membersUrl = url + '?tab=members'
  await expect(page).toHaveURL(membersUrl)

  const pinnedGroup = menu(page).getByRole('region', { name: '置顶项目列表' })
  const allGroup = menu(page).getByRole('region', { name: '全部项目列表' })
  const shortcut = pinnedGroup.getByRole('link', { name, exact: true })
  const directoryLink = allGroup.getByRole('link', { name, exact: true })
  const pin = allGroup.getByRole('button', { name: `置顶 ${name}`, exact: true })
  await directoryLink.hover()
  await expect(pin).toBeVisible()
  await expect(pin).toHaveCSS('opacity', '1')
  await expect(main(page).getByRole('button', { name: '置顶项目', exact: true })).toBeVisible()
  const projectReads = /\/api\/v1\/projects(?:\/[a-f0-9-]{36})?$/
  await page.route(projectReads, (route) => route.fulfill({ status: 503 }))
  await pin.click()
  await expect(shortcut).toBeVisible()
  await expect(directoryLink).toBeVisible()
  await expect(main(page).getByRole('button', { name: /^取消置顶(项目)?$/ })).toBeVisible()
  await expect(page).toHaveURL(membersUrl)
  await page.unroute(projectReads)
  await menu(page).getByRole('link', { name: '置顶项目', exact: true }).click()
  await expect(page).toHaveURL(/\/projects\/pinned$/)
  await page.reload()
  await expect(main(page).getByRole('heading', { name: '置顶项目', exact: true })).toBeVisible()
  await expect(shortcut).toBeVisible()
  await expect(directoryLink).toBeVisible()
  await expect(main(page).getByRole('link', { name: new RegExp(name) })).toHaveCount(0)
  await shortcut.click()
  await expect(page).toHaveURL(url)
  await main(page).getByRole('heading', { name, exact: true }).hover()
  await shortcut.focus()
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
  await expect(main(page).getByRole('link', { name: new RegExp(name) })).toHaveCount(0)
  await directoryLink.click()
  await expect(page).toHaveURL(url)
})

test.describe('触屏项目菜单', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 720 } })

  test('可在侧栏直接置顶、取消置顶并进入详情', async ({ page }) => {
    await page.goto('/projects')
    await expect(menu(page)).toBeHidden()
    await main(page).getByRole('button', { name: '打开项目列表', exact: true }).click()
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
    await main(page).getByText('返回列表', { exact: true }).tap()
    await expect(page).toHaveURL(/\/projects$/)
    await expect(project).toBeVisible()
  })
})

test('从项目发起聊天，继续旧会话后更新最近讨论与排序', async ({ page }) => {
  const suffix = randomUUID().slice(0, 8)
  const name = `讨论项目 ${suffix}`
  const projectUrl = await createProject(page, name, '管理项目相关的工作会话')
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
})
