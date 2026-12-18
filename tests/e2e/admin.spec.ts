import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from './fixture'
import { openAdminGroup, withManagedAdmin } from './admin-fixture'

async function expectRightDrawer(page: Page, dialog: ReturnType<Page['getByRole']>) {
  await expect(dialog).toBeVisible()
  await expect.poll(() => dialog.evaluate(node => {
    const rect = node.getBoundingClientRect()
    return [Math.round(rect.right), Math.round(rect.top), Math.round(rect.height)]
  })).toEqual([page.viewportSize()!.width, 0, page.viewportSize()!.height])
}

test('管理员可从首页和头像菜单进入后台，普通成员看不到入口', async ({ page }) =>
  withManagedAdmin(page, async ({ origin, member, login }) => {
    await page.goto(origin)
    const homeNav = page.getByRole('navigation', { name: '首页栏目' })
    const rail = page.getByRole('navigation', { name: '一级菜单' })
    const account = rail.getByRole('button', { name: '账户', exact: true })
    const accountMenu = page.getByRole('menu', { name: '账户菜单' })
    const adminEntry = '后台管理'
    const homeAdmin = homeNav.getByRole('link', { name: adminEntry })
    const adminHeading = page.getByRole('main').getByRole('heading', { name: '市场技能列表', exact: true })
    await expect(homeNav.getByRole('link')).toHaveText(['流程知识', '质量应用', '资料空间', '业务看板', adminEntry])
    await expect(rail.getByRole('button', { name: adminEntry, exact: true })).toHaveCount(0)
    await page.setViewportSize({ width: 375, height: 800 })
    await expect(homeAdmin).toBeInViewport({ ratio: 1 })
    await homeAdmin.click()
    await expect(page).toHaveURL(origin + '/admin')
    await expect(adminHeading).toBeVisible()

    await rail.getByRole('button', { name: '聊天', exact: true }).click()
    await account.click()
    await accountMenu.getByRole('menuitem', { name: adminEntry }).press('Enter')
    await expect(page).toHaveURL(origin + '/admin')
    await expect(adminHeading).toBeVisible()
    await expect(accountMenu).toBeHidden()

    await login(member)
    await page.goto(origin)
    await account.click()
    await expect(accountMenu).toBeVisible()
    await expect(homeAdmin).toHaveCount(0)
    await expect(accountMenu.getByRole('menuitem', { name: adminEntry })).toHaveCount(0)
  }))

test('桌面后台侧栏默认展开，三级菜单默认折叠并沿用插件菜单样式', async ({ page }) =>
  withManagedAdmin(page, async ({ origin }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(origin + '/plugins')
    const market = page.getByRole('complementary', { name: '插件菜单' }).getByRole('region', { name: '市场', exact: true })
    const marketToggle = market.getByRole('button', { name: '市场', exact: true })
    const pluginEntry = market.getByRole('button', { name: '插件市场', exact: true })
    const rowStyle = (row: typeof marketToggle) => row.evaluate(node => {
      const style = getComputedStyle(node)
      return [style.height, style.padding, style.gap, style.borderRadius, style.fontSize, style.fontWeight, style.backgroundColor]
    })
    const groupStyle = await rowStyle(marketToggle)
    const selectedStyle = await rowStyle(pluginEntry)
    const childIndent = (await pluginEntry.boundingBox())!.x - (await marketToggle.boundingBox())!.x

    const rail = page.getByRole('navigation', { name: '一级菜单' })
    await rail.getByRole('button', { name: '账户', exact: true }).click()
    await page.getByRole('menuitem', { name: '后台管理', exact: true }).click()
    const nav = page.getByRole('navigation', { name: '后台管理导航' })
    await expect(nav).toBeVisible()
    const groups = nav.getByRole('button')
    await expect(groups).toHaveText(['项目管理', '技能管理', '插件管理', '系统配置'])
    for (const toggle of await groups.all()) await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(nav.getByRole('link')).toHaveCount(0)

    const projectToggle = nav.getByRole('button', { name: '项目管理', exact: true })
    const skillsToggle = nav.getByRole('button', { name: '技能管理', exact: true })
    const projectList = nav.getByRole('region', { name: '项目管理', exact: true }).getByRole('link', { name: '项目列表', exact: true })
    expect(await rowStyle(projectToggle)).toEqual(groupStyle)
    await projectToggle.press('Space')
    await skillsToggle.press('Enter')
    await expect(projectToggle).toHaveAttribute('aria-expanded', 'true')
    const marketCards = nav.getByRole('link', { name: '市场技能列表', exact: true })
    await expect(marketCards).toHaveAttribute('aria-current', 'page')
    expect(await rowStyle(marketCards)).toEqual(selectedStyle)
    expect((await projectList.boundingBox())!.x - (await projectToggle.boundingBox())!.x).toBe(childIndent)
    await expect(page).toHaveURL(origin + '/admin')
    await projectList.press('Enter')
    await expect(page).toHaveURL(origin + '/admin/projects')
    await expect(projectList).toHaveAttribute('aria-current', 'page')
    await expect(skillsToggle).toHaveAttribute('aria-expanded', 'true')
    await projectToggle.press('Space')
    await expect(projectList).toBeHidden()
    await expect(page).toHaveURL(origin + '/admin/projects')

    await page.reload()
    await expect(nav).toBeVisible()
    await expect(projectToggle).toHaveAttribute('aria-expanded', 'false')
    await projectToggle.click()
    await expect(projectList).toHaveAttribute('aria-current', 'page')
    await rail.getByRole('button', { name: '聊天', exact: true }).click()
    await expect(page.getByRole('complementary', { name: '聊天菜单' })).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(origin + '/admin/projects')
    await expect(nav).toBeVisible()
    await expect(projectToggle).toHaveAttribute('aria-expanded', 'false')
  }))

for (const width of [1280, 390]) {
  test(`后台管理和聊天的二级菜单在 ${width}px 下对齐`, async ({ page }) =>
    withManagedAdmin(page, async ({ origin }) => {
      await page.setViewportSize({ width, height: 800 })
      const main = page.getByRole('main')
      const expand = main.getByRole('button', { name: '展开二级菜单', exact: true })
      const backdrop = page.getByRole('button', { name: '关闭二级菜单', exact: true })
      const narrow = width === 390
      async function measure(path: string, name: string) {
        await page.goto(origin + path)
        const menu = page.getByRole('complementary', { name })
        const collapse = menu.getByRole('button', { name: '收起二级菜单', exact: true })
        if (narrow) {
          await expect(menu).toBeHidden()
          await expand.click()
          await expect(backdrop).toBeVisible()
        }
        await expect(collapse).toBeVisible()
        const panel = (await menu.boundingBox())!
        const collapseButton = await collapse.boundingBox()
        const openMain = (await main.boundingBox())!
        await collapse.press('Enter')
        await expect(menu).toBeHidden()
        await expect(expand).toBeFocused()
        const expandButton = await expand.boundingBox()
        const closedMain = (await main.boundingBox())!
        expect(openMain.x - closedMain.x).toBe(narrow ? 0 : panel.width)
        await expand.press('Enter')
        await expect(collapse).toBeVisible()
        if (narrow) {
          await backdrop.click({ position: { x: width - closedMain.x - 10, y: 200 } })
          await expect(menu).toBeHidden()
          await expect(expand).toBeFocused()
        }
        return { panel, collapseButton, expandButton }
      }

      const chat = await measure('/chat', '聊天菜单')
      expect(await measure('/admin', '后台管理菜单')).toEqual(chat)
      if (narrow) {
        await page.setViewportSize({ width, height: 400 })
        await expand.click()
        const nav = page.getByRole('navigation', { name: '后台管理导航' })
        const settings = nav.getByRole('button', { name: '系统配置', exact: true })
        await expect(settings).toHaveAttribute('aria-expanded', 'false')
        await settings.click()
        await expect(nav).toBeVisible()
        await nav.getByRole('link', { name: '数据字典' }).click()
        await expect(page).toHaveURL(origin + '/admin/dictionaries')
        await expect(nav).toBeHidden()
        await expect(main).toBeFocused()
        await expect(expand).toBeVisible()
        const scrollTop = await main.evaluate(node => {
          node.scrollTop = 150
          return node.scrollTop
        })
        expect(scrollTop).toBeGreaterThan(50)
        expect(await expand.boundingBox()).toEqual(chat.expandButton)
        await expand.click()
        const collapse = page.getByRole('button', { name: '收起二级菜单', exact: true })
        await expect(collapse).toBeFocused()
        await expect(nav.getByRole('link', { name: '数据字典' })).toHaveAttribute('aria-current', 'page')
        await collapse.click()
        await expect(expand).toBeFocused()
        expect(await main.evaluate(node => node.scrollTop)).toBe(scrollTop)
      }
    }))
}

test('添加市场来源按字典名称选择并保存所属市场编码', async ({ page }) =>
  withManagedAdmin(page, async ({ origin }) => {
    await page.goto(origin + '/admin/skills/sources')
    await expect(page.getByRole('heading', { name: '市场来源配置' })).toBeVisible()
    const settings = await openAdminGroup(page, '系统配置')
    await settings.getByRole('link', { name: '市场来源配置' }).click()
    await expect(page).toHaveURL(origin + '/admin/market/sources')
    const breadcrumb = page.getByRole('navigation', { name: '面包屑' })
    await expect(breadcrumb.getByRole('link', { name: '系统配置' })).toBeVisible()
    const add = page.getByRole('button', { name: '新增来源' })
    await add.click()
    const editor = page.getByRole('dialog', { name: '新增市场来源' })
    const kind = editor.getByRole('combobox', { name: '所属市场' })
    await expect(kind).toHaveValue('skill')
    await editor.getByRole('button', { name: '取消' }).click()

    const session = await page.request.get(origin + '/api/v1/auth/session')
    const { data: { context } } = await session.json()
    const values = origin + '/api/v1/admin/dictionaries/market_kinds/values/'
    const headers = { Origin: origin, 'X-Agent-Session-Context': context }
    await expect(await page.request.patch(values + 'plugin', { headers, data: { name: '团队插件市场' } })).toBeOK()
    await expect(await page.request.patch(values + 'skill', { headers, data: { enabled: false } })).toBeOK()

    await add.click()
    await expect(kind.getByRole('option', { name: '团队插件市场' })).toHaveAttribute('value', 'plugin')
    await expect(kind.locator('option[value="skill"]')).toHaveCount(0)
    await kind.selectOption('plugin')
    await expect(editor.getByLabel('在市场启用')).not.toBeChecked()
    await expect(editor).toContainText('公开仓库，仅读取')
    await editor.getByLabel('来源编码').fill('team-plugins')
    await editor.getByLabel('来源名称').fill('团队插件仓库')
    await editor.getByLabel('仓库地址').fill('https://github.com/example/plugins')
    await editor.getByRole('button', { name: '保存来源' }).click()
    const row = page.getByRole('row', { name: /团队插件仓库/ })
    await expect(row).toContainText('团队插件市场')
    await expect(row).toContainText('市场不可见')
    await row.getByRole('button', { name: '启用 团队插件仓库' }).click()
    const enable = page.getByRole('dialog', { name: '启用市场来源' })
    await expect(enable).toContainText('暂无可展示内容')
    await enable.getByRole('button', { name: '确认启用' }).click()
    await expect(row).toContainText('已启用')
    await expect(row).toContainText('未同步')
    await row.getByRole('button', { name: '停用 团队插件仓库' }).click()
    await page.getByRole('button', { name: '确认停用' }).click()
    await expect(row).toContainText('市场不可见')
    await page.reload()
    await row.getByRole('button', { name: '修改 团队插件仓库' }).click()
    await expect(page.getByRole('dialog').getByLabel('所属市场')).toHaveValue('plugin')
    await page.getByRole('button', { name: '取消', exact: true }).click()

    await add.click()
    await expect(kind).toHaveValue('plugin')
    await editor.getByLabel('来源编码').fill('stale-plugins')
    await editor.getByLabel('来源名称').fill('另一个插件仓库')
    await editor.getByLabel('仓库地址').fill('https://github.com/example/other')
    await expect(await page.request.patch(values + 'plugin', { headers, data: { enabled: false } })).toBeOK()
    await editor.getByRole('button', { name: '保存来源' }).click()
    await expect(editor.getByText('暂无可用市场，请检查 market_kinds 字典。')).toBeVisible()
    await expect(editor.getByRole('button', { name: '保存来源' })).toBeDisabled()
  }))

test('管理员按所属市场筛选来源并维护官方与仓库来源', async ({ page }) =>
  withManagedAdmin(page, async ({ origin }) => {
    await page.goto(origin + '/admin/market/sources')
    const table = page.getByRole('table', { name: '市场来源配置' })
    const row = (name: string) => table.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) })
    const filters = page.getByRole('search', { name: '市场来源配置查询' })
    await expect(filters.getByRole('combobox', { name: '来源类型' })).toHaveCount(0)
    await filters.getByRole('combobox', { name: '所属市场' }).selectOption('plugin')
    await filters.getByRole('button', { name: '查询', exact: true }).click()
    await expect(row('官方插件')).toBeVisible()
    await expect(row('官方技能')).toHaveCount(0)
    await expect(row('官方插件').getByRole('checkbox')).toBeDisabled()
    await expect(row('官方插件').getByRole('checkbox')).toHaveAccessibleDescription('官方来源不支持删除。')
    await expect(table.getByRole('checkbox', { name: '全选当前页' })).toBeDisabled()

    await expect(table.getByRole('columnheader')).toHaveText([
      '', '来源编码', '来源名称', '所属市场', '官方类型', '仓库地址', '分支', '最近同步', '市场状态', '操作',
    ])
    await expect(row('官方插件').getByRole('cell').last().getByRole('button')).toHaveText(['修改'])
    await row('官方插件').getByRole('button', { name: 'official-plugin', exact: true }).click()
    const detail = page.getByRole('dialog', { name: '市场来源详情' })
    await expectRightDrawer(page, detail)
    await expect(detail.getByText('是', { exact: true })).toBeVisible()
    await expect(detail.getByText('https://git.example.org/fixtures/plugins', { exact: true })).toBeVisible()
    await expect(detail.getByText('test-bot', { exact: true })).toBeVisible()
    await expect(detail.getByText('••••••••', { exact: true })).toBeVisible()
    const fieldLayout = (fields: ReturnType<Page['locator']>) => fields.evaluateAll(nodes => nodes.slice(0, 7).map(node => {
      const { x, y, width, height } = node.getBoundingClientRect()
      return [x, y, width, height].map(Math.round)
    }))
    const desktop = page.viewportSize()!
    const detailLayout = await fieldLayout(detail.locator('dd'))
    expect(detailLayout[0][1]).toBe(detailLayout[1][1])
    await expect(detail.getByText('卡片总数')).toBeVisible()
    await expect(detail.locator('input, select, textarea')).toHaveCount(0)
    await expect(detail.getByRole('button', { name: '保存来源' })).toHaveCount(0)
    await page.setViewportSize({ width: 390, height: 800 })
    await expectRightDrawer(page, detail)
    const mobileLayout = await fieldLayout(detail.locator('dd'))
    expect(mobileLayout[0][1]).toBeLessThan(mobileLayout[1][1])
    expect(await detail.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await detail.getByRole('button', { name: '关闭', exact: true }).last().click()

    await page.setViewportSize(desktop)
    await row('官方插件').getByRole('button', { name: '修改 官方插件' }).click()
    const edit = page.getByRole('dialog', { name: '修改市场来源' })
    await expectRightDrawer(page, edit)
    expect(await fieldLayout(edit.locator('input, select'))).toEqual(detailLayout)
    await page.setViewportSize({ width: 390, height: 800 })
    await expectRightDrawer(page, edit)
    await expect.poll(() => edit.evaluate(node => Math.round(node.getBoundingClientRect().width))).toBe(390)
    await expect(edit.getByLabel('官方类型')).toHaveValue('official')
    await expect(edit.getByLabel('Access Token', { exact: true })).toHaveValue('')
    await expect(edit.getByLabel('Git 用户名')).toHaveValue('test-bot')
    await expect(edit.getByLabel('Access Token', { exact: true })).toHaveAttribute('placeholder', '••••••••')
    await expect(edit.getByRole('button', { name: '验证写入权限' })).toBeVisible()
    await edit.getByLabel('Git 用户名').fill('discard-on-switch')
    await edit.getByLabel('Access Token', { exact: true }).fill(randomUUID())
    await expect(edit.getByText('draft/shared')).toBeVisible()
    await expect(edit.getByText('market/shared')).toBeVisible()
    await expect(edit.getByText('installed/plugins')).toBeVisible()
    await edit.getByLabel('官方类型').selectOption('repository')
    await expect(edit.getByRole('button', { name: '验证写入权限' })).toHaveCount(0)
    await expect(edit.getByLabel('Git 用户名')).toHaveCount(0)
    await expect(edit.getByLabel('Access Token', { exact: true })).toHaveCount(0)
    await edit.getByLabel('分支', { exact: true }).fill('release/latest')
    const endpoint = origin + '/api/v1/admin/market/sources/test-connection'
    await page.route(endpoint, route => route.fulfill({ json: { success: true, data: { reachable: true } } }))
    const anonymous = page.waitForRequest(endpoint)
    await edit.getByRole('button', { name: '测试连接' }).click()
    expect((await anonymous).postDataJSON()).toEqual({ sourceType: 'repository', kind: 'plugin', check: 'read',
      gitProvider: 'gitlab', repoUrl: 'https://git.example.org/fixtures/plugins', defaultBranch: 'release/latest' })
    await edit.getByLabel('来源名称').fill('插件仓库')
    await edit.getByLabel('Git 平台').selectOption('gitlab')
    await edit.getByLabel('仓库地址').fill('https://git.example.org/fixtures/plugins')
    await edit.getByLabel('分支', { exact: true }).fill('main')
    await edit.getByRole('button', { name: '保存来源' }).click()
    await expect(row('插件仓库')).toBeVisible()

    const collapse = page.getByRole('button', { name: '收起二级菜单', exact: true })
    if (await collapse.isVisible()) await collapse.click()
    await page.getByRole('button', { name: '新增来源' }).click()
    const create = page.getByRole('dialog', { name: '新增市场来源' })
    await create.getByLabel('官方类型').selectOption('official')
    await expect(create.getByText('installed/shared')).toBeVisible()
    await create.getByLabel('所属市场').selectOption('plugin')
    await expect(create.getByText('installed/plugins')).toBeVisible()
    await create.getByLabel('来源编码').fill('new-official-plugin')
    await create.getByLabel('来源名称').fill('新官方插件')
    const probe = create.getByRole('button', { name: '测试连接' })
    await expect(probe).toBeDisabled()
    await expect(create.getByLabel('Git 平台')).toHaveJSProperty('required', true)
    await expect(create.getByLabel('仓库地址')).toHaveJSProperty('required', true)
    await expect(create.getByLabel('分支', { exact: true })).toHaveJSProperty('required', false)
    await create.getByLabel('分支', { exact: true }).clear()
    await create.getByLabel('Git 平台').selectOption('gitlab')
    const repoUrl = 'https://git.example.org/fixtures/new-plugins'
    await create.getByLabel('仓库地址').fill(repoUrl)
    const token = create.getByLabel('Access Token', { exact: true })
    const username = create.getByLabel('Git 用户名')
    await expect(token).toHaveAttribute('type', 'password')
    await expect(token).toHaveJSProperty('required', true)
    await expect(username).toHaveJSProperty('required', true)
    await expect(probe).toBeDisabled()
    const credential = { username: 'test-operator', token: randomUUID() }
    await username.fill(credential.username)
    await token.fill(credential.token)
    const sent = page.waitForRequest(endpoint)
    await probe.click()
    expect((await sent).method()).toBe('POST')
    expect((await sent).postDataJSON()).toEqual({ gitProvider: 'gitlab', repoUrl, kind: 'plugin', sourceType: 'official',
      check: 'read', credential })
    await expect(create.getByRole('status')).toContainText('可读取')
    await create.getByLabel('仓库地址').fill(repoUrl + '-updated')
    await expect(create.getByRole('status')).toHaveCount(0)
    await expect(token).toHaveValue('')
    await expect(username).toHaveValue('')
    await expect(probe).toBeDisabled()
    await page.route(endpoint, route => route.fulfill({ status: 503, json: { success: false } }), { times: 1 })
    await username.fill(credential.username)
    await token.fill(credential.token)
    await probe.click()
    await expect(create.getByRole('alert')).toBeVisible()
    await create.getByLabel('仓库地址').fill(repoUrl)
    await expect(create.getByRole('alert')).toHaveCount(0)
    await username.fill(credential.username)
    await token.fill(credential.token)
    await create.getByRole('button', { name: '保存来源' }).click()
    await expect(row('新官方插件').getByRole('cell', { name: '是', exact: true })).toBeVisible()

    await row('新官方插件').getByRole('button', { name: 'new-official-plugin', exact: true }).click()
    await expect(detail.getByText('••••••••', { exact: true })).toBeVisible()
    await expect(detail.getByText(credential.username, { exact: true })).toBeVisible()
    await expect(detail).not.toContainText(credential.token)
    await detail.getByRole('button', { name: '关闭', exact: true }).last().click()
    await row('新官方插件').getByRole('button', { name: '修改 新官方插件' }).click()
    const storedToken = edit.getByLabel('Access Token', { exact: true })
    await expect(storedToken).toHaveValue('')
    await expect(storedToken).toHaveJSProperty('required', false)
    const storedUsername = edit.getByLabel('Git 用户名')
    await expect(storedUsername).toHaveValue(credential.username)
    await storedUsername.fill('replacement-user')
    await expect(storedToken).toHaveJSProperty('required', true)
    await expect(edit.getByRole('button', { name: '测试连接' })).toBeDisabled()
    await storedUsername.fill(credential.username)
    await expect(storedToken).toHaveJSProperty('required', false)
    await page.route(endpoint, route => route.fulfill({ json: { success: true, data: { reachable: true, writable: true } } }))
    const checkWrite = page.waitForRequest(endpoint)
    await edit.getByRole('button', { name: '验证写入权限' }).click()
    expect((await checkWrite).postDataJSON()).toEqual({ gitProvider: 'gitlab', repoUrl, kind: 'plugin', sourceType: 'official',
      check: 'write', sourceCode: 'new-official-plugin' })
    await expect(edit.getByRole('status')).toContainText('推送服务')
    await edit.getByLabel('所属市场').selectOption('skill')
    await expect(storedToken).toHaveJSProperty('required', true)
    await expect(storedUsername).toHaveValue('')
    await expect(storedToken).not.toHaveAttribute('placeholder', '••••••••')
    await edit.getByLabel('所属市场').selectOption('plugin')
    await edit.getByLabel('Git 平台').selectOption('github')
    await expect(storedToken).toHaveJSProperty('required', true)
    await edit.getByLabel('Git 平台').selectOption('gitlab')
    await expect(storedUsername).toHaveValue(credential.username)
    await edit.getByLabel('排序').fill('3')
    const patch = page.waitForRequest(origin + '/api/v1/admin/market/sources/new-official-plugin')
    await edit.getByRole('button', { name: '保存来源' }).click()
    expect((await patch).postDataJSON()).toEqual({ sortOrder: 3 })
    await expect(edit).toBeHidden()

    const deleteSelected = page.getByRole('button', { name: '删除', exact: true })
    await expect(deleteSelected).toBeDisabled()
    const official = row('新官方插件').getByRole('checkbox')
    await expect(official).toBeDisabled()
    await table.getByRole('checkbox', { name: '全选当前页' }).check()
    await expect(official).not.toBeChecked()
    await expect(row('插件仓库').getByRole('checkbox')).toBeChecked()
    await deleteSelected.click()
    const remove = page.getByRole('dialog', { name: '删除市场来源' })
    await expect(remove).toContainText('插件仓库')
    await expect(remove).not.toContainText('新官方插件')
    await expect(remove).not.toContainText('凭据')
    await expect(remove).toContainText('不会删除远端仓库')
    await expect(remove).toContainText('无法撤销')
    await expect(remove.getByRole('button', { name: '确认删除 1 个来源' })).toBeVisible()
    await remove.getByRole('button', { name: '取消', exact: true }).click()
    await expect(row('插件仓库').getByRole('checkbox')).toBeChecked()
    await deleteSelected.click()
    await remove.getByRole('button', { name: '确认删除' }).click()
    await expect(row('插件仓库')).toHaveCount(0)
    await expect(page.getByText('已删除 1 个来源。')).toBeVisible()
    const fresh = await page.context().newPage()
    await fresh.goto(origin + '/admin/market/sources')
    await expect(fresh.getByRole('rowheader', { name: '新官方插件', exact: true })).toBeVisible()
    await expect(fresh.getByRole('rowheader', { name: '插件仓库', exact: true })).toHaveCount(0)
  }))

test('用户安装技能翻页时末页记录已卸载，自动返回最后一个有效页', async ({ page }) =>
  withManagedAdmin(page, async ({ origin, seedInstallations }) => {
    await seedInstallations()
    // Simulate a larger first page. Subsequent requests see only the two remaining installations.
    await page.route('**/api/v1/admin/skills/installations?*', async route => {
      const response = await route.fetch()
      const { data } = await response.json()
      const items = Array.from({ length: 10 }, (_, i) => ({
        ...data.items[1], id: String(i + 1), owner: { username: 'user' + i, displayName: '操作员' + i },
      }))
      await route.fulfill({ json: { success: true, data: { items, total: 11 } } })
    }, { times: 1 })
    await page.goto(origin + '/admin/skills/installations')
    const pagination = page.getByRole('navigation', { name: '用户安装技能分页' })
    await expect(pagination).toContainText('共 11 条')
    const user = page.getByRole('rowheader').first()
    await expect(user).toContainText('操作员0')
    await expect(user).toContainText('user0')
    await pagination.getByRole('button', { name: '下一页' }).click()
    await expect(pagination).toContainText('共 2 条')
    await expect(pagination.getByRole('button', { name: '第 1 页' })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('table', { name: '用户安装技能' })).toContainText('设备巡检')
  }))

test('用户安装技能按位置区分同代号，支持筛选、只读详情和重置', async ({ page }) =>
  withManagedAdmin(page, async ({ origin, seedInstallations }) => {
    await page.goto(origin + '/admin')
    const group = await openAdminGroup(page, '技能管理')
    await group.getByRole('link', { name: '用户安装技能' }).click()
    await expect(page).toHaveURL(origin + '/admin/skills/installations')
    const table = page.getByRole('table', { name: '用户安装技能' })
    await expect(table).toContainText('暂无符合条件的安装记录')
    await seedInstallations()
    await page.reload()
    const pagination = page.getByRole('navigation', { name: '用户安装技能分页' })
    await expect(pagination).toContainText('共 2 条')
    await pagination.getByLabel('每页条数').selectOption('20')
    await expect(table.getByRole('button', { name: 'report-tools' })).toHaveCount(2)
    await expect(table).toContainText('报表工具')
    await expect(table).toContainText('设备巡检')
    await expect(table.getByRole('checkbox')).toHaveCount(0)
    const search = page.getByRole('search', { name: '用户安装技能查询' })
    await search.getByRole('searchbox').fill('  巡检  ')
    await search.getByLabel('安装位置').selectOption('project')
    await search.getByLabel('安装来源').selectOption('repository')
    await search.getByRole('button', { name: '查询' }).click()
    const code = table.getByRole('button', { name: 'report-tools' })
    await expect(code).toHaveCount(1)
    await expect(table).toContainText('数据仓库')
    await expect(table).toContainText('v3')
    await code.press('Enter')
    const drawer = page.getByRole('dialog', { name: '安装详情' })
    await expectRightDrawer(page, drawer)
    await expect(drawer).toContainText('外部报表工具')
    await expect(drawer).toContainText('设备巡检')
    await expect(drawer.getByRole('textbox')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(code).toBeFocused()
    await page.route('**/api/v1/admin/skills/installations?*', route => route.abort(), { times: 1 })
    await search.getByRole('button', { name: '重置' }).click()
    await table.getByRole('button', { name: '重试' }).click()
    await expect(code).toHaveCount(2)
    await page.getByRole('button', { name: '收起二级菜单', exact: true }).click()
    await page.setViewportSize({ width: 390, height: 800 })
    await table.getByRole('row').filter({ hasText: 'v2' }).getByRole('button').click()
    await expectRightDrawer(page, drawer)
    await expect(drawer).toHaveCSS('width', '390px')
    await expect(drawer).toContainText('个人')
  }))

test('市场技能列表按代号查看只读详情，混合删除复核状态并保留未删除项', async ({ page }) =>
  withManagedAdmin(page, async ({ origin }) => {
    const { data: { context } } = await (await page.request.get(origin + '/api/v1/auth/session')).json()
    const headers = { Origin: origin, 'X-Agent-Session-Context': context }
    const path = origin + '/api/v1/admin/skills'
    await expect(await page.request.post(path + '/sources', { headers, data: {
      sourceCode: 'team', kind: 'skill', name: '团队仓库', gitProvider: 'github',
      repoUrl: 'https://github.com/example/team', defaultBranch: 'main',
    } })).toBeOK()
    const ids: string[] = []
    for (const code of ['weekly', 'monthly', 'daily']) {
      const response = await page.request.post(path + '/items', { headers, data: {
        sourceCode: 'team', kind: 'skill', repoPath: 'skills/' + code, title: code + ' 报告', summary: '报告内容',
        status: code === 'daily' ? 'published' : 'draft',
      } })
      await expect(response).toBeOK()
      ids.push((await response.json()).data.id)
    }
    await page.goto(origin + '/admin/skills')
    const table = page.getByRole('table', { name: '市场技能列表' })
    await expect(table.getByRole('columnheader')).toHaveText(['', '技能代号', '技能名称', '来源', '分类', '上架状态', '系统安装状态', '上架时间', '操作'])
    const selectAll = table.getByRole('checkbox', { name: '全选当前页' })
    await selectAll.check()
    const code = table.getByRole('button', { name: 'weekly', exact: true })
    const details = page.getByRole('dialog', { name: '卡片详情' })
    for (const width of [1280, 390]) {
      if (width === 390) await page.getByRole('button', { name: '收起二级菜单' }).click()
      await page.setViewportSize({ width, height: 820 })
      await code.press('Enter')
      await expectRightDrawer(page, details)
      await expect(details).toContainText('skills/weekly')
      await expect(details).toContainText('报告内容')
      await expect(details.locator('input, select, textarea')).toHaveCount(0)
      if (width === 390) await expect(details).toHaveCSS('width', '390px')
      await page.keyboard.press('Escape')
      await expect(code).toBeFocused()
      await expect(selectAll).toBeChecked()
    }
    const requested: string[] = []
    page.on('request', req => {
      if (req.method() === 'DELETE') requested.push(req.url())
    })
    await page.getByRole('button', { name: '删除', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '删除技能卡片' })
    await expect(dialog).toContainText('已选 3 张技能卡片，待删除 2 张，保留 1 张')
    await expect(dialog.getByRole('listitem').filter({ hasText: 'daily' })).toContainText('请先下架')
    const monthly = path + '/items/' + ids[1]
    const { data: { revision } } = await (await page.request.get(monthly, { headers })).json()
    await expect(await page.request.patch(monthly, { headers, data: { title: '新的月报', expectedRevision: revision } })).toBeOK()
    await dialog.getByRole('button', { name: '确认删除 2 张技能卡片' }).click()
    await expect(dialog).toContainText('已删除 1 张技能卡片，保留 1 张，未完成 1 张')
    await expect(dialog.getByRole('alert')).toContainText('已变更')
    expect(requested.sort()).toEqual(ids.slice(0, 2).map(id => path + '/items/' + id).sort())
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(table.getByRole('checkbox', { name: '选择 新的月报' })).toBeChecked()
    await expect(table.getByRole('checkbox', { name: '选择 daily 报告' })).toBeChecked()
    await expect(code).toHaveCount(0)
  }))

test('市场技能列表在工具栏批量下架，取消保留勾选，混选时只提交已上架技能', async ({ page }) =>
  withManagedAdmin(page, async ({ origin }) => {
    const { data: { context } } = await (await page.request.get(origin + '/api/v1/auth/session')).json()
    const headers = { Origin: origin, 'X-Agent-Session-Context': context }
    const path = origin + '/api/v1/admin/skills'
    await expect(await page.request.post(path + '/sources', { headers, data: {
      sourceCode: 'reports', kind: 'skill', name: '报告仓库', gitProvider: 'github',
      repoUrl: 'https://github.com/example/reports', defaultBranch: 'main',
    } })).toBeOK()
    const published: string[] = []
    for (const code of ['weekly', 'monthly', 'draft', 'archived']) {
      const response = await page.request.post(path + '/items', { headers, data: {
        sourceCode: 'reports', kind: 'skill', repoPath: 'skills/' + code, title: code + ' 报告', summary: '报告内容',
        status: code === 'draft' ? 'draft' : 'published',
      } })
      await expect(response).toBeOK()
      const { data: card } = await response.json()
      const url = path + '/items/' + card.id
      if (code === 'archived') {
        const { sourceCode, skillCode, title, status, repoPath, repoPathType, repoRefType, repoRef } = card
        const expected = { sourceCode, skillCode, title, status, repoPath, repoPathType, repoRefType, repoRef, expectedVersion: null }
        await expect(await page.request.patch(url, { headers, data: { status: 'unlisted', expected } })).toBeOK()
      } else if (code !== 'draft') published.push(url)
    }
    await page.goto(origin + '/admin/skills')
    const table = page.getByRole('table', { name: '市场技能列表' })
    const unlist = page.getByRole('button', { name: '下架', exact: true })
    const all = table.getByRole('checkbox', { name: '全选当前页' })
    await expect(table.getByRole('row')).toHaveCount(5)
    await expect(table.getByRole('button', { name: /预览|下架/ })).toHaveCount(0)
    await expect(unlist).toBeDisabled()
    await table.getByRole('checkbox', { name: '选择 draft 报告' }).check()
    await table.getByRole('checkbox', { name: '选择 archived 报告' }).check()
    await expect(unlist).toBeDisabled()
    await all.check()
    const requests: string[] = []
    page.on('request', req => {
      if (req.method() === 'PATCH' && req.url().startsWith(path + '/items/')) requests.push(req.url())
    })
    await unlist.click()
    const dialog = page.getByRole('dialog', { name: '下架技能卡片' })
    await expect(dialog).toContainText('weekly 报告')
    await expect(dialog).toContainText('monthly 报告')
    await dialog.getByRole('button', { name: '取消' }).click()
    await expect(all).toBeChecked()
    expect(requests).toEqual([])
    await unlist.click()
    await dialog.getByRole('button', { name: '确认下架 2 张技能卡片' }).click()
    await expect(page.getByText('已下架 2 张技能卡片。已跳过 2 张未上架的卡片。')).toBeVisible()
    expect(requests.sort()).toEqual(published.sort())
    await expect(table.getByText('已下架', { exact: true })).toHaveCount(3)
    await expect(table.getByText('草稿', { exact: true })).toHaveCount(1)
    await expect(all).toBeChecked()
    await expect(unlist).toBeDisabled()

    for (const code of ['weekly', 'monthly']) {
      await table.getByRole('button', { name: '上架 ' + code + ' 报告' }).click()
      await expect(table.getByRole('row').filter({ hasText: code + ' 报告' })).toContainText('已上架')
    }
    await unlist.click()
    const { data: { revision } } = await (await page.request.get(published[0]!, { headers })).json()
    await expect(await page.request.patch(published[0]!, { headers, data: { repoPath: 'skills/replaced', expectedRevision: revision } })).toBeOK()
    await dialog.getByRole('button', { name: '确认下架 2 张技能卡片' }).click()
    await expect(dialog).toContainText('已下架 1 张技能卡片，跳过 2 张，未完成 1 张')
    await expect(dialog.getByRole('alert')).toContainText('已变更')
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(table.getByRole('row').filter({ hasText: 'replaced' })).toContainText('已上架')
  }))

test('市场卡片的代号由来源确定，同一来源的草稿占用代号，切换来源后可保存', async ({ page }) =>
  withManagedAdmin(page, async ({ origin }) => {
    const icon = 'https://images.example.test/report.svg'
    const avatar = 'https://images.example.test/missing.png'
    await page.route('https://images.example.test/**', route => route.request().url() === icon
      ? route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="12"/></svg>' })
      : route.fulfill({ status: 404, body: '' }))
    const session = await page.request.get(origin + '/api/v1/auth/session')
    const { data: { context } } = await session.json()
    const headers = { Origin: origin, 'X-Agent-Session-Context': context }
    const path = origin + '/api/v1/admin/skills'
    for (const sourceCode of ['team-one', 'team-two']) {
      await expect(await page.request.post(path + '/sources', { headers, data: {
        sourceCode, kind: 'skill', name: sourceCode, gitProvider: 'github',
        repoUrl: 'https://github.com/example/' + sourceCode, defaultBranch: 'main',
      } })).toBeOK()
    }
    await expect(await page.request.post(path + '/items', { headers, data: {
      sourceCode: 'team-one', kind: 'skill', repoPath: 'skills/report', title: '报告草稿', summary: '尚未上架',
    } })).toBeOK()
    await page.goto(origin + '/admin')
    const table = page.getByRole('table', { name: '市场技能列表' })
    await expect(table.getByRole('row').filter({ hasText: '报告草稿' })).toContainText('report')
    await page.getByRole('button', { name: '新建卡片' }).click()
    const editor = page.getByRole('dialog', { name: '新建卡片' })
    await expectRightDrawer(page, editor)
    await expect(editor).toContainText('SKILL.md')
    await expect(editor.getByRole('button', { name: /预览/ })).toHaveCount(0)
    await editor.getByLabel('来源', { exact: true }).selectOption('team-one')
    const save = editor.getByRole('button', { name: '保存卡片' })
    await editor.getByLabel('简介').fill('来自其他目录')
    await editor.getByLabel('技能名称').fill('   ')
    await save.click()
    await expect(editor.getByRole('alert')).toContainText('技能名称')
    await editor.getByLabel('技能名称').fill('另一张卡片')
    await editor.getByLabel('作者：', { exact: true }).fill('报告小组')
    await expect(editor.getByRole('button', { name: '图片地址', exact: true })).toHaveCount(0)
    const changeIcon = editor.getByRole('button', { name: '更换技能图标', exact: true })
    const iconInput = editor.getByLabel('图标地址')
    await changeIcon.click()
    await expect(iconInput).toBeFocused()
    await expect(editor.getByLabel('作者头像地址')).toBeHidden()
    await iconInput.fill('http://images.example.test/unsafe.png')
    await changeIcon.click()
    await expect(iconInput).toBeFocused()
    const creates: string[] = []
    page.on('request', request => {
      if (request.method() === 'POST' && request.url() === path + '/items') creates.push(request.postDataJSON().sourceCode)
    })
    await iconInput.fill(icon)
    await iconInput.press('Enter')
    await expect(iconInput).toBeHidden()
    await expect(editor.locator('.skill-card-icon img')).toHaveJSProperty('naturalWidth', 24)
    expect(creates).toEqual([])
    await editor.getByLabel('仓库内路径').fill('another/report')
    const attempt = page.waitForResponse(response => response.url() === path + '/items' && response.request().method() === 'POST')
    await save.click()
    const conflict = await attempt
    expect(conflict.status()).toBe(409)
    expect(conflict.request().postDataJSON()).not.toHaveProperty('skillCode')
    await expect(editor.getByRole('alert')).toContainText('代号')
    await editor.getByLabel('来源', { exact: true }).selectOption('team-two')
    await save.click()
    await expect(editor).toBeHidden()
    expect(creates).toEqual(['team-one', 'team-two'])
    const second = table.getByRole('row').filter({ hasText: '另一张卡片' })
    await expect(second).toContainText('team-two')
    await expect(second).toContainText('report')
    await expect(second.getByRole('button', { name: /预览/ })).toHaveCount(0)
    await second.getByRole('button', { name: '修改 另一张卡片' }).click()
    const edit = page.getByRole('dialog', { name: '修改卡片' })
    await expectRightDrawer(page, edit)
    await expect(edit).toContainText('report')
    await expect(edit.getByLabel('技能名称')).toHaveValue('另一张卡片')
    await expect(edit.getByLabel('作者：', { exact: true })).toHaveValue('报告小组')
    await expect(edit.locator('.skill-card-icon img')).toHaveAttribute('src', icon)
    await edit.getByLabel('作者：', { exact: true }).fill('月报小组')
    await expect(edit.getByRole('button', { name: '图片地址', exact: true })).toHaveCount(0)
    const editIcon = edit.getByRole('button', { name: '更换技能图标', exact: true })
    const editAvatar = edit.getByRole('button', { name: '更换作者头像', exact: true })
    const savedIcon = edit.getByLabel('图标地址')
    const avatarInput = edit.getByLabel('作者头像地址')
    await editIcon.click()
    await expect(savedIcon).toBeFocused()
    await expect(savedIcon).toHaveValue(icon)
    await editAvatar.click()
    await expect(savedIcon).toBeHidden()
    await expect(avatarInput).toBeFocused()
    const missingImage = page.waitForResponse(avatar)
    await avatarInput.fill(avatar)
    await avatarInput.blur()
    expect((await missingImage).status()).toBe(404)
    await expect(edit.locator('.skill-card-avatar svg')).toBeVisible()
    await edit.getByRole('button', { name: '清空', exact: true }).click()
    await expect(editAvatar).toBeFocused()
    await editAvatar.click()
    await expect(avatarInput).toHaveValue('')
    const retry = page.waitForResponse(avatar)
    await avatarInput.fill(avatar)
    await avatarInput.blur()
    expect((await retry).status()).toBe(404)
    await editIcon.click()
    await expect(avatarInput).toBeHidden()
    await expect(savedIcon).toHaveValue(icon)
    await editAvatar.click()
    await expect(avatarInput).toHaveValue(avatar)
    await editAvatar.click()
    await expect(avatarInput).toBeHidden()
    await edit.getByLabel('仓库内路径').fill('another/monthly')
    await expect(edit.getByRole('button', { name: /预览/ })).toHaveCount(0)
    const patch = page.waitForRequest(request => request.url().startsWith(path + '/items/') && request.method() === 'PATCH')
    await edit.getByRole('button', { name: '保存卡片' }).click()
    const submitted = (await patch).postDataJSON()
    expect(submitted).not.toHaveProperty('skillCode')
    expect(submitted).toEqual({ expectedRevision: expect.stringMatching(/^[a-f0-9]{64}$/), repoPath: 'another/monthly',
      authorAvatarUrl: avatar, authorName: '月报小组' })
    await expect(second).toContainText('monthly')
    await second.getByRole('button', { name: 'monthly', exact: true }).click()
    const details = page.getByRole('dialog', { name: '卡片详情' })
    await expect(details.locator('h3').filter({ hasText: '另一张卡片' })).toBeVisible()
    await expect(details).toContainText('monthly')
    await expect(details).toContainText('月报小组')
    await expect(details.locator('.skill-card-icon img')).toHaveJSProperty('naturalWidth', 24)
    await expect(details.locator('.skill-card-avatar svg')).toBeVisible()
    await expect(details.getByRole('button', { name: /图片地址|更换技能图标|更换作者头像/ })).toHaveCount(0)
    await expect(details).not.toContainText(icon)
    await expect(details).not.toContainText(avatar)
    await expect(details.locator('input, select, textarea')).toHaveCount(0)
    await details.getByRole('button', { name: '关闭', exact: true }).click()
    await second.getByRole('button', { name: '修改 另一张卡片' }).click()
    const desktop = page.viewportSize()!
    await page.setViewportSize({ width: 390, height: 820 })
    await expectRightDrawer(page, edit)
    await editAvatar.click()
    await edit.getByRole('button', { name: '清空', exact: true }).click()
    await editIcon.click()
    await expect(savedIcon).toHaveValue(icon)
    await expect(edit.getByRole('button', { name: '完成', exact: true })).toBeInViewport()
    await edit.getByRole('button', { name: '完成', exact: true }).click()
    await expect(editIcon).toBeFocused()
    await editIcon.click()
    const clearAvatar = page.waitForRequest(request => request.url().startsWith(path + '/items/') && request.method() === 'PATCH')
    await edit.getByRole('button', { name: '保存卡片' }).click()
    expect((await clearAvatar).postDataJSON()).toEqual({ expectedRevision: expect.stringMatching(/^[a-f0-9]{64}$/), authorAvatarUrl: null })
    await expect(edit).toBeHidden()
    await page.setViewportSize(desktop)
    await second.getByRole('button', { name: '上架 另一张卡片' }).click()
    const remove = page.getByRole('button', { name: '删除', exact: true })
    await expect(second).toContainText('已上架')
    await expect(second.getByRole('button', { name: /下架|删除/ })).toHaveCount(0)
    await expect(remove).toBeDisabled()
    const selected = second.getByRole('checkbox')
    await selected.check()
    await expect(table.getByRole('checkbox', { name: '全选当前页' })).toBeChecked({ indeterminate: true })
    await remove.click()
    const confirmation = page.getByRole('dialog', { name: '删除技能卡片' })
    await expect(confirmation).toContainText('请先下架')
    await expect(confirmation.getByRole('button', { name: /确认删除/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '下架', exact: true }).click()
    const unlist = page.getByRole('dialog', { name: '下架技能卡片' })
    await unlist.getByRole('button', { name: '确认下架 1 张技能卡片' }).click()
    await expect(page.getByText('已下架 1 张技能卡片。')).toBeVisible()
    await expect(second).toContainText('已下架')
    await expect(selected).toBeChecked()
    await remove.click()
    await expect(confirmation.getByRole('button', { name: '取消' })).toBeFocused()
    await expect(confirmation).toContainText('team-two')
    await expect(confirmation).toContainText('monthly')
    await expect(confirmation).toContainText('不会删除上游仓库中的文件')
    await confirmation.getByRole('button', { name: '取消' }).click()
    await remove.click()
    await confirmation.getByRole('button', { name: '确认删除' }).click()
    await expect(page.getByText('已删除 1 张技能卡片。')).toBeVisible()
    await expect(second).toHaveCount(0)
    await expect(table.getByRole('row').filter({ hasText: '报告草稿' })).toContainText('report')
  }))

test('批量删除市场来源时保留受保护的来源并逐项提示', async ({ page }) =>
  withManagedAdmin(page, async ({ origin }) => {
    const session = await page.request.get(origin + '/api/v1/auth/session')
    const { data: { context } } = await session.json()
    const headers = { Origin: origin, 'X-Agent-Session-Context': context }
    const path = origin + '/api/v1/admin/skills'
    await expect(await page.request.post(path + '/sources', { headers, data: {
      sourceCode: 'linked-source', kind: 'skill', name: '关联来源', gitProvider: 'github',
      repoUrl: 'https://github.com/example/skills', defaultBranch: 'main',
    } })).toBeOK()
    await expect(await page.request.post(path + '/items', { headers, data: {
      sourceCode: 'linked-source', kind: 'skill', repoPath: 'skills/example', title: '关联卡片', summary: '来源引用测试',
    } })).toBeOK()
    for (const kind of ['skill', 'plugin']) {
      await expect(await page.request.post(origin + '/api/v1/admin/market/sources', { headers, data: {
        sourceCode: 'free-' + kind, kind, sourceType: 'repository', name: '空来源 ' + kind,
        gitProvider: 'github', repoUrl: 'https://github.com/example/' + kind, defaultBranch: 'main',
      } })).toBeOK()
    }
    await page.goto(origin + '/admin/market/sources')
    const table = page.getByRole('table', { name: '市场来源配置' })
    const row = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name: '关联来源' }) })
    const selectAll = table.getByRole('checkbox', { name: '全选当前页' })
    const deleteSelected = page.getByRole('button', { name: '删除', exact: true })
    await row.getByRole('checkbox').check()
    await expect(selectAll).toHaveJSProperty('indeterminate', true)
    const search = page.getByRole('search', { name: '市场来源配置查询' })
    await search.getByRole('searchbox').fill('来源')
    await search.getByRole('button', { name: '查询', exact: true }).click()
    await expect(deleteSelected).toBeDisabled()
    await selectAll.check()
    await expect(table.locator('tbody input:checked')).toHaveCount(3)
    await selectAll.uncheck()
    await expect(deleteSelected).toBeDisabled()
    await selectAll.check()
    await deleteSelected.click()
    const remove = page.getByRole('dialog', { name: '删除市场来源' })
    for (const code of ['free-plugin', 'free-skill', 'linked-source']) await expect(remove).toContainText(code)
    await expect(remove).not.toContainText('official-')
    await expect(remove).toContainText('已选 3 个来源，待删除 2 个，保留 1 个')
    await expect(remove).toContainText('排除名单')
    await expect(remove).toContainText('保留同步记录')
    const protectedRow = remove.getByRole('listitem').filter({ hasText: 'linked-source' })
    await expect(protectedRow).toContainText('已关联 1 张市场卡片')
    await expect(protectedRow).toContainText('已停用')
    await expect(protectedRow).toContainText('https://github.com/example/skills')
    await expect(protectedRow).toContainText('main')
    const sent: string[] = []
    page.on('request', request => {
      if (request.method() === 'DELETE') sent.push(new URL(request.url()).pathname.split('/').at(-1)!)
    })
    await remove.getByRole('button', { name: '确认删除 2 个来源' }).click()
    await expect(remove).toContainText('已删除 2 个来源')
    expect(sent.sort()).toEqual(['free-plugin', 'free-skill'])
    await expect(remove).toContainText('关联来源')
    await remove.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(table.getByRole('rowheader')).toHaveText(['关联来源'])
    await expect(row.getByRole('checkbox')).toBeChecked()
    await deleteSelected.click()
    await expect(remove).toContainText('所选来源均无法删除')
    await expect(remove.getByRole('button', { name: /确认删除/ })).toHaveCount(0)
    await remove.getByRole('button', { name: '关闭', exact: true }).click()
    const fresh = await page.context().newPage()
    await fresh.goto(origin + '/admin/market/sources')
    await expect(fresh.getByRole('rowheader', { name: '关联来源', exact: true })).toBeVisible()
    await expect(fresh.getByRole('table', { name: '市场来源配置' }).getByRole('rowheader')).toHaveCount(3)
    await expect(fresh.getByRole('button', { name: '删除', exact: true })).toBeDisabled()
    await expect(row.getByRole('checkbox')).toBeChecked()
  }))

test('删除确认后重新检查来源引用，部分失败时只保留失败项', async ({ page }) =>
  withManagedAdmin(page, async ({ origin }) => {
    const { data: { context } } = await (await page.request.get(origin + '/api/v1/auth/session')).json()
    const headers = { Origin: origin, 'X-Agent-Session-Context': context }
    const path = origin + '/api/v1/admin/skills'
    for (const code of ['later', 'empty']) {
      await expect(await page.request.post(path + '/sources', { headers, data: {
        sourceCode: code, kind: 'skill', name: code, gitProvider: 'github',
        repoUrl: 'https://github.com/example/' + code, defaultBranch: 'main',
      } })).toBeOK()
    }
    await page.goto(origin + '/admin/market/sources')
    for (const code of ['later', 'empty']) await page.getByRole('checkbox', { name: '选择 ' + code }).check()
    await page.getByRole('button', { name: '删除', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '删除市场来源' })
    await expect(dialog).toContainText('待删除 2 个')
    await expect(await page.request.post(path + '/items', { headers, data: {
      sourceCode: 'later', kind: 'skill', repoPath: 'skills/sample', title: '新增引用', summary: '确认期间新增卡片',
    } })).toBeOK()
    await dialog.getByRole('button', { name: '确认删除 2 个来源' }).click()
    await expect(dialog.getByRole('alert')).toContainText('该来源仍在使用，无法删除')
    await expect(dialog).toContainText('已删除 1 个来源')
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(page.getByRole('checkbox', { name: '选择 later' })).toBeChecked()
    await expect(page.getByRole('checkbox', { name: '选择 empty' })).toHaveCount(0)
  }))

test('管理员维护数据字典、工作目录和市场卡片，普通成员直接访问时被拒绝', async ({ page }) =>
  withManagedAdmin(page, async ({ origin, member, login }) => {
    await page.goto(origin + '/admin/dictionaries')
    const skills = await openAdminGroup(page, '技能管理')
    const settings = await openAdminGroup(page, '系统配置')
    await expect(skills.getByRole('link')).toHaveText(['市场技能列表', '系统安装技能', '用户安装技能'])
    await expect(settings.getByRole('link', { name: '市场来源配置' })).toBeVisible()
    await expect(settings.getByRole('link', { name: '数据字典' })).toHaveAttribute('aria-current', 'page')
    const main = page.getByRole('main')
    await main.getByRole('button', { name: '新增字典类型' }).click()
    const type = page.getByRole('dialog', { name: '新增字典类型' })
    await type.getByLabel('字典编码').fill('SKILL_SETTINGS')
    await type.getByLabel('字典名称').fill('技能设置')
    await type.getByRole('radio', { name: '两层结构', exact: true }).check()
    await type.getByRole('button', { name: '创建字典' }).click()
    await expect(main.getByRole('heading', { name: '技能设置' })).toBeVisible()
    const collapse = page.getByRole('button', { name: '收起二级菜单', exact: true })
    const expand = page.getByRole('button', { name: '展开二级菜单', exact: true })
    const topOffset = () => main.evaluate(node => {
      return node.querySelector('[aria-label="字典类型"]')!.getBoundingClientRect().top - node.getBoundingClientRect().top
    })
    const before = await topOffset()
    await collapse.click()
    await expect(expand).toBeFocused()
    expect(await topOffset()).toBe(before)
    await expand.click()
    await expect(collapse).toBeFocused()

    async function addValue(title: string, code: string, name: string, json = '') {
      const dialog = page.getByRole('dialog', { name: title })
      await dialog.getByLabel('字典值编码').fill(code)
      await dialog.getByLabel('字典值名称').fill(name)
      if (json) await dialog.getByLabel('配置值（JSON，可选）').fill(json)
      await dialog.getByRole('button', { name: '保存', exact: true }).click()
      await expect(dialog).toBeHidden()
    }
    await main.getByRole('button', { name: '新增一级分类' }).click()
    await addValue('新增一级分类', 'display', '显示设置')
    const row = main.getByRole('row').filter({ hasText: '显示设置' })
    await row.getByRole('button', { name: '新增子项' }).click()
    await addValue('新增子项', 'page_size', '分页大小', '24')
    await row.getByRole('button', { name: '收起 显示设置' }).click()
    await expect(main.getByText('分页大小', { exact: true })).toBeHidden()
    await row.getByRole('button', { name: '展开 显示设置' }).click()
    await page.reload()
    await expect(main.getByRole('row').filter({ hasText: '分页大小' }).getByRole('cell', { name: '24', exact: true })).toBeVisible()

    const editType = page.getByRole('dialog', { name: '编辑字典类型' })
    await main.getByRole('button', { name: '编辑字典', exact: true }).click()
    await expectRightDrawer(page, editType)
    await editType.getByLabel('描述').fill('用于维护技能显示配置。')
    await editType.getByRole('button', { name: '保存修改' }).click()
    await expect(main.getByText('用于维护技能显示配置。')).toBeVisible()

    const editValue = page.getByRole('dialog', { name: '编辑字典值' })
    const valueSearch = main.getByRole('searchbox', { name: '搜索字典值' })
    await valueSearch.fill('page_size')
    await main.getByRole('row').filter({ hasText: '分页大小' }).getByRole('button', { name: '编辑', exact: true }).click()
    await expectRightDrawer(page, editValue)
    await expect(editValue).toContainText('SKILL_SETTINGS')
    await expect(editValue).toContainText('显示设置')
    await expect(editValue.getByLabel('字典值编码')).toHaveAttribute('readonly', '')
    const desktopSize = page.viewportSize()!
    await page.setViewportSize({ width: 375, height: 800 })
    await expect.poll(() => editValue.evaluate(node => Math.round(node.getBoundingClientRect().width))).toBe(375)
    const config = editValue.getByLabel('配置值（JSON，可选）')
    const saveValue = editValue.getByRole('button', { name: '保存', exact: true })
    await editValue.getByLabel('字典值名称').fill('每页条数')
    await config.fill('{')
    await saveValue.click()
    await expect(editValue.getByRole('alert')).toHaveText('配置值必须是有效的 JSON。')
    await expect(editValue.getByLabel('字典值名称')).toHaveValue('每页条数')
    await config.fill('48')
    await editValue.getByLabel('排序').fill('5')
    await editValue.getByRole('switch', { name: '启用字典值' }).uncheck()
    await page.setViewportSize(desktopSize)
    await saveValue.click()
    await expect(editValue).toBeHidden()
    await expect(valueSearch).toHaveValue('page_size')
    const editedRow = main.getByRole('row').filter({ hasText: '每页条数' })
    await expect(editedRow).toContainText('停用')
    await expect(editedRow.getByRole('cell', { name: '48', exact: true })).toBeVisible()
    await expect(editedRow.getByRole('cell', { name: '5', exact: true })).toBeVisible()

    await main.getByRole('button', { name: '新增字典类型' }).click()
    await type.getByLabel('字典编码').fill('OTHER_SETTINGS')
    await type.getByLabel('字典名称').fill('其他设置')
    await type.getByRole('button', { name: '创建字典' }).click()
    await expect(main.getByRole('heading', { name: '其他设置' })).toBeVisible()
    const types = main.getByRole('group', { name: '字典类型列表' })
    await types.getByRole('button', { name: '技能设置' }).click()
    const deleteButton = main.getByRole('button', { name: '删除字典', exact: true })
    const deleteType = page.getByRole('dialog', { name: '删除字典类型' })
    await deleteButton.click()
    await expect(deleteType).toContainText('SKILL_SETTINGS')
    await expect(deleteType).toContainText('2 个字典值')
    const cancelDelete = deleteType.getByRole('button', { name: '取消', exact: true })
    await expect(cancelDelete).toBeFocused()
    await cancelDelete.click()
    await expect(deleteButton).toBeFocused()
    await expect(main.getByRole('heading', { name: '技能设置' })).toBeVisible()
    await deleteButton.click()
    const session = await page.request.get(origin + '/api/v1/auth/session')
    const { data: { context } } = await session.json() as { data: { context: string } }
    const concurrentChange = await page.request.post(origin + '/api/v1/admin/dictionaries/SKILL_SETTINGS/values', {
      headers: { Origin: origin, 'X-Agent-Session-Context': context },
      data: { code: 'concurrent', name: '并发新增' },
    })
    await expect(concurrentChange).toBeOK()
    await deleteType.getByRole('button', { name: '确认删除', exact: true }).click()
    await expect(deleteType.getByRole('alert')).toHaveText('字典已有变更，请关闭弹窗后重新确认。')
    await cancelDelete.click()
    await deleteButton.click()
    await expect(deleteType).toContainText('3 个字典值')
    await deleteType.getByRole('button', { name: '确认删除', exact: true }).click()
    await expect(types.getByRole('button', { name: '技能设置' })).toHaveCount(0)
    await expect(main.getByRole('searchbox', { name: '搜索字典类型' })).toBeFocused()
    await expect(main.getByRole('heading', { name: '其他设置' })).toBeVisible()
    await deleteButton.click()
    await deleteType.getByRole('button', { name: '确认删除', exact: true }).click()
    await expect(types.getByRole('button', { name: '其他设置' })).toHaveCount(0)
    await expect(types.getByRole('button').filter({ hasText: 'sys_server_dir_type' })).toBeVisible()
    await page.reload()
    await expect(types.getByRole('button').filter({ hasText: 'sys_server_dir_type' })).toBeVisible()

    await test.step('按字典类型新增、编辑、筛选及删除独立工作目录记录', async () => {
      const headers = { Origin: origin, 'X-Agent-Session-Context': context }
      const dictionaryValues = origin + '/api/v1/admin/dictionaries/sys_server_dir_type/values'
      const records = origin + '/api/v1/admin/work-directories'
      const customType = 'session_archive'
      await expect(await page.request.post(dictionaryValues, {
        headers, data: { code: customType, name: '会话存档' },
      })).toBeOK()
      await expect(await page.request.post(dictionaryValues, {
        headers, data: { code: 'old_archive', name: '停用类型', enabled: false },
      })).toBeOK()

      await openAdminGroup(page, '系统配置')
      await settings.getByRole('link', { name: '工作目录' }).click()
      await expect(page).toHaveURL(origin + '/admin/work-directories')
      const breadcrumb = main.getByRole('navigation', { name: '面包屑' })
      await expect(breadcrumb.getByRole('link', { name: '后台管理' })).toBeVisible()
      await breadcrumb.getByRole('link', { name: '系统配置', exact: true }).click()
      await expect(page).toHaveURL(origin + '/admin/settings/overview')
      await page.reload()
      await main.getByRole('navigation', { name: '管理入口' }).getByRole('link', { name: '工作目录' }).click()
      await expect(breadcrumb.getByRole('heading', { name: '工作目录' })).toHaveAttribute('aria-current', 'page')

      const table = main.getByRole('table', { name: '工作目录' })
      const pages = main.getByRole('navigation', { name: '工作目录分页' })
      await expect(pages.getByText('共 0 条')).toBeVisible()
      await expect(table.getByText('暂无工作目录记录')).toBeVisible()
      const add = main.getByRole('button', { name: '新增', exact: true })
      const create = page.getByRole('dialog', { name: '新增工作目录' })
      const edit = page.getByRole('dialog', { name: '编辑工作目录' })
      const remove = page.getByRole('dialog', { name: '删除工作目录' })
      const choice = create.getByRole('combobox', { name: '目录类型', exact: true })
      const rowFor = (path: string) => table.getByRole('row').filter({ has: page.getByRole('cell', { name: path, exact: true }) })
      const firstPath = 'archives/first'
      const otherPath = 'archives/second'

      for (const path of [firstPath, otherPath]) {
        await add.click()
        await expect(choice).toBeVisible()
        const options = await choice.locator('option').evaluateAll(nodes =>
          nodes.map(node => (node as HTMLOptionElement).value).filter(Boolean).sort())
        expect(options).toEqual(['plugin_repo_dir', 'project-root-dir', customType, 'skill_repo_dir'].sort())
        await choice.selectOption(customType)
        await create.getByLabel('目录路径', { exact: true }).fill(path)
        await create.getByRole('button', { name: '保存', exact: true }).click()
        await expect(rowFor(path)).toContainText('会话存档')
      }
      await expect(pages.getByText('共 2 条')).toBeVisible()
      await page.reload()
      const changedPath = 'content/moved'
      await rowFor(firstPath).getByRole('button', { name: '编辑' }).click()
      await expect(edit.getByLabel('目录类型')).toHaveValue(customType)
      await expect(edit.getByLabel('目录路径')).toHaveValue(firstPath)
      await edit.getByLabel('目录类型').selectOption('skill_repo_dir')
      await edit.getByLabel('目录路径').fill(changedPath)
      await edit.getByRole('button', { name: '保存' }).click()
      await expect(rowFor(changedPath)).toContainText('skill_repo_dir')
      await expect(rowFor(otherPath)).toContainText('会话存档')
      await expect(rowFor(firstPath)).toHaveCount(0)

      const viewport = page.viewportSize()!
      await page.setViewportSize({ width: 375, height: 800 })
      for (const name of ['编辑', '删除']) {
        const visible = await rowFor(changedPath).getByRole('button', { name, exact: true }).evaluate(button => {
          const scroller = button.closest('[role="region"]')!
          const bounds = scroller.getBoundingClientRect()
          const control = button.getBoundingClientRect()
          return scroller.scrollLeft === 0 && control.left >= bounds.left && control.right <= Math.min(bounds.right, window.innerWidth)
        })
        expect(visible).toBe(true)
      }
      await page.setViewportSize(viewport)

      await openAdminGroup(page, '系统配置')
      await settings.getByRole('link', { name: '数据字典' }).click()
      await types.getByRole('button').filter({ hasText: 'sys_server_dir_type' }).click()
      const archiveValue = main.getByRole('row').filter({ hasText: customType })
      await archiveValue.getByRole('button', { name: '删除' }).click()
      const confirmDelete = page.getByRole('dialog', { name: '删除字典值' })
      await confirmDelete.getByRole('button', { name: '确认删除' }).click()
      await expect(confirmDelete.getByRole('alert')).toContainText('工作目录')
      await confirmDelete.getByRole('button', { name: '取消' }).click()
      await settings.getByRole('link', { name: '工作目录' }).click()

      await rowFor(otherPath).getByRole('button', { name: '删除' }).click()
      await remove.getByRole('button', { name: '取消' }).click()
      await expect(rowFor(otherPath)).toBeVisible()
      await rowFor(otherPath).getByRole('button', { name: '删除' }).click()
      await remove.getByRole('button', { name: '确认删除' }).click()
      await expect(rowFor(otherPath)).toHaveCount(0)
      await expect(rowFor(changedPath)).toBeVisible()
      await expect(pages.getByText('共 1 条')).toBeVisible()
      await expect(await page.request.delete(dictionaryValues + '/' + customType, { headers })).toBeOK()

      for (let i = 1; i <= 11; i++) {
        await expect(await page.request.post(records, {
          headers, data: { dirTypeCode: 'plugin_repo_dir', directoryPath: 'plugins/example-' + i },
        })).toBeOK()
      }
      await page.reload()
      await expect(pages.getByText('共 12 条')).toBeVisible()
      await pages.getByRole('combobox', { name: '每页条数' }).selectOption('10')
      await expect(table.locator('tbody tr')).toHaveCount(10)
      await pages.getByRole('button', { name: '下一页' }).click()
      await expect(table.locator('tbody tr')).toHaveCount(2)
      const filters = main.getByRole('search', { name: '工作目录搜索' })
      const keyword = filters.getByRole('searchbox', { name: '关键词' })
      const filterType = filters.getByRole('combobox', { name: '目录类型' })
      await keyword.fill('CONTENT/MOVED')
      await filterType.selectOption('plugin_repo_dir')
      await filters.getByRole('button', { name: '查询', exact: true }).click()
      await expect(table.getByText('暂无符合条件的工作目录')).toBeVisible()
      await filterType.selectOption('skill_repo_dir')
      await filters.getByRole('button', { name: '查询', exact: true }).click()
      await expect(pages.getByRole('button', { name: '第 1 页' })).toHaveAttribute('aria-current', 'page')
      await expect(pages.getByText('共 1 条')).toBeVisible()
      await expect(rowFor(changedPath)).toBeVisible()
      await filters.getByRole('button', { name: '重置', exact: true }).click()
      await expect(keyword).toHaveValue('')
      await expect(pages.getByText('共 12 条')).toBeVisible()
      await pages.getByRole('combobox', { name: '每页条数' }).selectOption('20')
      await expect(table.locator('tbody tr')).toHaveCount(12)
    })

    await test.step('新增、筛选和维护仓库来源', async () => {
      await openAdminGroup(page, '系统配置')
      await settings.getByRole('link', { name: '市场来源配置' }).click()
      const breadcrumb = main.getByRole('navigation', { name: '面包屑' })
      await expect(breadcrumb.getByRole('heading', { name: '市场来源配置' })).toHaveAttribute('aria-current', 'page')
      const table = main.getByRole('table', { name: '市场来源配置' })
      const official = table.getByRole('row').filter({ hasText: '官方技能' })
      await expect(official.getByRole('button')).toHaveText(['official-skill', '修改'])

      await main.getByRole('button', { name: '新增来源' }).click()
      const editor = page.getByRole('dialog', { name: '新增市场来源' })
      await expect(editor.getByRole('combobox', { name: '所属市场' })).toHaveValue('skill')
      await editor.getByLabel('在市场启用').check()
      await editor.getByLabel('来源编码').fill('test-catalog')
      await editor.getByLabel('来源名称').fill('测试仓库')
      await editor.getByLabel('仓库地址').fill('https://github.com/example/catalog')
      await editor.getByRole('button', { name: '保存来源' }).click()
      const source = table.getByRole('row').filter({ hasText: '测试仓库' })
      await expect(source).toContainText('test-catalog')
      const pages = main.getByRole('navigation', { name: '市场来源配置分页' })
      await expect(pages.getByText('共 3 条')).toBeVisible()

      const filters = main.getByRole('search', { name: '市场来源配置查询' })
      await filters.getByRole('searchbox', { name: '关键词' }).fill('test-catalog')
      await filters.getByRole('combobox', { name: '状态', exact: true }).selectOption('enabled')
      await filters.getByRole('button', { name: '查询', exact: true }).click()
      await expect(pages.getByText('共 1 条')).toBeVisible()
      const edit = page.getByRole('dialog', { name: '修改市场来源' })
      await source.getByRole('button', { name: '修改 测试仓库' }).click()
      await expectRightDrawer(page, edit)
      await page.setViewportSize({ width: 390, height: 800 })
      await expectRightDrawer(page, edit)
      await expect.poll(() => edit.evaluate(node => Math.round(node.getBoundingClientRect().width))).toBe(390)
      await expect(edit.getByLabel('官方类型')).toHaveValue('repository')
      await edit.getByLabel('在市场启用').uncheck()
      await edit.getByRole('button', { name: '保存来源' }).click()
      await expect(table.getByText('暂无符合条件的来源')).toBeVisible()
      await page.setViewportSize(desktopSize)
      await filters.getByRole('button', { name: '重置', exact: true }).click()
      await source.getByRole('button', { name: '修改 测试仓库' }).click()
      await edit.getByLabel('在市场启用').check()
      await edit.getByRole('button', { name: '保存来源' }).click()
      await expect(source).toContainText('已启用')
      await page.reload()
      await expect(pages.getByText('共 3 条')).toBeVisible()
      await expect(source).toContainText('已启用')

      for (let index = 1; index <= 19; index++) {
        await expect(await page.request.post(origin + '/api/v1/admin/skills/sources', {
          headers: { Origin: origin, 'X-Agent-Session-Context': context }, data: {
            sourceCode: `zz-source-${index}`, name: `分页来源 ${index}`, kind: 'skill', gitProvider: 'github',
            repoUrl: `https://github.com/example/catalog-${index}`, defaultBranch: 'main',
          },
        })).toBeOK()
      }
      await page.reload()
      await expect(pages.getByText('共 22 条')).toBeVisible()
      await pages.getByRole('combobox', { name: '每页条数' }).selectOption('10')
      const selectAll = table.getByRole('checkbox', { name: '全选当前页' })
      await selectAll.check()
      await expect(table.locator('tbody input:disabled')).toHaveCount(2)
      await expect(table.locator('tbody input:checked')).toHaveCount(8)
      await expect(selectAll).toBeChecked()
      const tableRegion = main.getByRole('region', { name: '来源列表' })
      await tableRegion.evaluate(region => { region.scrollTop = region.scrollHeight })
      await expect.poll(() => tableRegion.evaluate(region => region.scrollTop)).toBeGreaterThan(0)
      const jump = pages.getByRole('spinbutton', { name: '跳转页码' })
      await jump.fill('3')
      await pages.getByRole('button', { name: '下一页' }).click()
      await expect(jump).toHaveValue('2')
      await expect(table.locator('tbody input:checked')).toHaveCount(0)
      await expect(selectAll).not.toBeChecked()
      await expect.poll(() => tableRegion.evaluate(region => region.scrollTop)).toBe(0)
      await pages.getByRole('button', { name: '上一页' }).click()
      await expect(jump).toHaveValue('1')
    })

    await test.step('按条件查询、分页和查看市场技能详情', async () => {
      const marketPath = origin + '/api/v1/admin/skills'
      const headers = { Origin: origin, 'X-Agent-Session-Context': context }
      for (let index = 1; index <= 11; index++) {
        await expect(await page.request.post(marketPath + '/items', { headers, data: {
          sourceCode: 'test-catalog', kind: 'skill', repoPath: `skills/card-${index}`,
          title: index === 11 ? '精选技能' : `测试技能 ${index}`, summary: '分页回归数据。',
          status: index === 11 ? 'published' : 'draft',
        } })).toBeOK()
      }
      await openAdminGroup(page, '技能管理')
      await skills.getByRole('link', { name: '市场技能列表' }).click()
      const breadcrumb = main.getByRole('navigation', { name: '面包屑' })
      const currentCrumb = breadcrumb.getByRole('heading', { name: '市场技能列表', exact: true })
      await expect(currentCrumb).toHaveAttribute('aria-current', 'page')
      await expect(breadcrumb.getByRole('link', { name: '市场技能列表', exact: true })).toHaveCount(0)
      const parentCrumb = breadcrumb.getByRole('link', { name: '技能管理', exact: true })
      for (const property of ['font-size', 'font-weight', 'color']) {
        const value = await parentCrumb.evaluate((link, property) => getComputedStyle(link).getPropertyValue(property), property)
        await expect(currentCrumb).toHaveCSS(property, value)
      }
      const filters = main.getByRole('search', { name: '市场技能列表查询' })
      const table = main.getByRole('table', { name: '市场技能列表' })
      const paginator = main.getByRole('navigation', { name: '市场技能列表分页' })
      await expect(table.getByRole('row')).toHaveCount(12)
      const checkAll = table.getByRole('checkbox', { name: '全选当前页' })
      await checkAll.check()
      await expect(main.getByText('已选 11 项')).toBeVisible()
      await paginator.getByRole('combobox', { name: '每页条数' }).selectOption('10')
      await expect(table.getByRole('row')).toHaveCount(11)
      await expect(checkAll).not.toBeChecked()
      await checkAll.check()
      await expect(main.getByText('已选 10 项')).toBeVisible()
      await paginator.getByRole('button', { name: '下一页' }).click()
      await expect(table.getByRole('row')).toHaveCount(2)
      await expect(checkAll).not.toBeChecked()
      await checkAll.check()
      await expect(main.getByText('已选 1 项')).toBeVisible()
      await paginator.getByRole('spinbutton', { name: '跳转页码' }).fill('1')
      await paginator.getByRole('button', { name: '前往' }).click()
      await expect(table.getByRole('row')).toHaveCount(11)

      await checkAll.check()
      await filters.getByRole('searchbox', { name: '关键词' }).fill('card-11')
      await filters.getByRole('combobox', { name: '来源' }).selectOption('test-catalog')
      await filters.getByRole('combobox', { name: '上架状态' }).selectOption('published')
      await filters.getByRole('button', { name: '查询', exact: true }).click()
      await expect(paginator.getByText('共 1 条')).toBeVisible()
      await expect(checkAll).not.toBeChecked()
      await table.getByRole('button', { name: 'card-11', exact: true }).click()
      const details = page.getByRole('dialog', { name: '卡片详情' })
      await expect(details).toContainText('精选技能')
      await details.getByRole('button', { name: '关闭', exact: true }).click()
      await filters.getByRole('button', { name: '重置', exact: true }).click()
      await expect(paginator.getByText('共 11 条')).toBeVisible()

      await expect(await page.request.post(marketPath + '/items', { headers, data: {
        sourceCode: 'test-catalog', kind: 'skill', repoPath: 'skills/another-draft', title: '额外草稿', summary: '页码回退验证。',
      } })).toBeOK()
      await filters.getByRole('combobox', { name: '上架状态' }).selectOption('draft')
      await filters.getByRole('button', { name: '查询', exact: true }).click()
      await paginator.getByRole('button', { name: '下一页' }).click()
      await expect(paginator.getByRole('button', { name: '第 2 页', exact: true })).toHaveAttribute('aria-current', 'page')
      await table.getByRole('button', { name: /^上架 / }).click()
      await expect(paginator.getByText('共 10 条')).toBeVisible()
      await expect(paginator.getByRole('button', { name: '第 1 页', exact: true })).toHaveAttribute('aria-current', 'page')
      await main.getByRole('button', { name: '新建卡片' }).click()
      const newCard = page.getByRole('dialog', { name: '新建卡片' })
      await newCard.getByLabel('技能名称').fill('新增草稿')
      await newCard.getByLabel('简介').fill('列表增长后保留当前页。')
      await newCard.getByLabel('仓库内路径').fill('skills/added-draft')
      await newCard.getByRole('button', { name: '保存卡片' }).click()
      await expect(paginator.getByText('共 11 条')).toBeVisible()
      await expect(paginator.getByRole('button', { name: '第 1 页', exact: true })).toHaveAttribute('aria-current', 'page')

      await breadcrumb.getByRole('link', { name: '技能管理', exact: true }).press('Enter')
      await expect(page).toHaveURL(origin + '/admin/skills/overview')
      await expect(breadcrumb.getByRole('heading', { name: '技能管理', exact: true })).toBeFocused()
      const entries = main.getByRole('navigation', { name: '管理入口' })
      await expect(entries.getByRole('link')).toHaveText(['市场技能列表', '系统安装技能', '用户安装技能'])
      await page.reload()
      await expect(breadcrumb.getByRole('heading', { name: '技能管理', exact: true })).toBeVisible()
      await breadcrumb.getByRole('link', { name: '后台管理', exact: true }).click()
      await expect(page).toHaveURL(origin + '/admin/overview')
      await expect(breadcrumb.getByRole('heading', { name: '后台管理', exact: true })).toBeFocused()
      await expect(entries.getByRole('link', { name: '数据字典', exact: true })).toBeVisible()
      await entries.getByRole('link', { name: '技能管理', exact: true }).click()
      await entries.getByRole('link', { name: '市场技能列表', exact: true }).click()
      await expect(page).toHaveURL(origin + '/admin')
      await expect(breadcrumb.getByRole('heading', { name: '市场技能列表', exact: true })).toBeFocused()
    })

    await login(member)
    await page.goto(origin + '/admin/work-directories')
    await expect(main.getByRole('heading', { name: '没有后台管理权限' })).toBeVisible()
    await page.goto(origin + '/admin/dictionaries')
    await expect(main.getByRole('heading', { name: '没有后台管理权限' })).toBeVisible()
    await expect(page.getByRole('button', { name: '后台管理', exact: true })).toHaveCount(0)
  }))

test('管理员按名称和状态查询项目，查看完整项目 ID 及已移除项目详情', async ({ page, browser }) =>
  withManagedAdmin(page, async ({ origin, member, login }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const projectsApi = origin + '/api/v1/projects'
    const session = await page.request.get(origin + '/api/v1/auth/session')
    const { data: { context } } = await session.json() as { data: { context: string } }
    const headers = { Origin: origin, 'X-Agent-Session-Context': context }
    const projects: { id: string; name: string }[] = []
    for (let index = 0; index < 12; index++) {
      const response = await page.request.post(projectsApi, {
        headers: { ...headers, 'Idempotency-Key': randomUUID() },
        data: { name: `台账验收项目 ${index}`, description: '仅项目所有者可查看的说明。', icon: 'folder' },
      })
      await expect(response).toBeOK()
      const { data } = await response.json() as { data: { id: string; name: string } }
      expect(data.id).toMatch(/^[1-9][0-9]{0,18}$/)
      projects.push(data)
    }
    const [removed] = projects
    await expect(await page.request.delete(projectsApi + '/' + removed.id, { headers })).toBeOK()

    await page.goto(origin + '/admin/overview')
    const main = page.getByRole('main')
    const projectMenu = await openAdminGroup(page, '项目管理')
    await expect(projectMenu.getByRole('link', { name: '项目列表', exact: true })).toBeVisible()
    await page.route(/\/api\/v1\/admin\/projects\?/, route => route.fulfill({
      status: 503, json: { success: false, error: { code: 'CAPABILITY_UNAVAILABLE', message: '项目列表暂时不可用' } },
    }), { times: 1 })
    await main.getByRole('navigation', { name: '管理入口' }).getByRole('link', { name: '项目管理', exact: true }).click()
    await expect(page).toHaveURL(origin + '/admin/projects')
    await main.getByRole('alert').getByRole('button', { name: '重试' }).click()
    const filters = main.getByRole('search', { name: '搜索项目' })
    const table = main.getByRole('table', { name: '项目记录' })
    const pagination = main.getByRole('navigation', { name: '项目列表分页' })
    await expect(table.getByRole('columnheader', { name: '项目 ID' })).toBeVisible()
    await expect(pagination.getByText('共 11 条')).toBeVisible()
    await expect(table.getByRole('row')).toHaveCount(11)
    await pagination.getByRole('button', { name: '下一页' }).click()
    await expect(table.getByRole('row')).toHaveCount(2)

    await filters.getByRole('searchbox', { name: '关键词' }).fill('台账验收项目 11')
    await filters.getByRole('button', { name: '查询' }).click()
    await expect(pagination.getByText('共 1 条')).toBeVisible()
    await expect(table.getByRole('cell', { name: projects[11].id, exact: true })).toBeVisible()
    await filters.getByRole('button', { name: '重置' }).click()
    await expect(pagination.getByText('共 11 条')).toBeVisible()
    await filters.getByRole('combobox', { name: '项目状态' }).selectOption('removed')
    await filters.getByRole('button', { name: '查询' }).click()
    await expect(pagination.getByText('共 1 条')).toBeVisible()
    await expect(table.getByRole('cell', { name: removed.id, exact: true })).toBeVisible()
    const detailPath = origin + '/admin/projects/' + removed.id
    await page.route(origin + '/api/v1/admin/projects/' + removed.id, route => route.fulfill({
      status: 503, json: { success: false, error: { code: 'CAPABILITY_UNAVAILABLE', message: '项目详情暂时不可用' } },
    }), { times: 1 })
    const projectLink = table.getByRole('link', { name: removed.name })
    const drawer = page.getByRole('dialog', { name: '项目详情' })
    const closeDrawer = drawer.getByRole('button', { name: '关闭弹窗' })
    await projectLink.click()
    await expect(page).toHaveURL(detailPath)
    await expect(drawer).toBeVisible()
    await expect(closeDrawer).toBeFocused()
    await expect(main.getByRole('table', { name: '项目记录', includeHidden: true })).toBeAttached()
    await expect.poll(() => drawer.evaluate(dialog => Math.round(dialog.getBoundingClientRect().right))).toBe(1440)
    await expect.poll(() => drawer.evaluate(dialog => Math.round(dialog.getBoundingClientRect().width))).toBe(576)
    await drawer.getByRole('alert').getByRole('button', { name: '重试' }).click()
    await expect(drawer.getByRole('heading', { name: removed.name })).toBeVisible()
    await expect(drawer.getByText(removed.id, { exact: true })).toBeVisible()
    await expect(drawer.getByText('移除时间', { exact: true })).toBeVisible()
    await expect(drawer.getByText('仅项目所有者可查看的说明。')).toHaveCount(0)
    await page.mouse.click(page.viewportSize()!.width - 30, page.viewportSize()!.height - 30)
    await expect(drawer).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(origin + '/admin/projects')
    await expect(drawer).toBeHidden()
    await expect(projectLink).toBeFocused()
    await expect(filters.getByRole('combobox', { name: '项目状态' })).toHaveValue('removed')
    await page.goForward()
    await expect(drawer).toBeVisible()
    await closeDrawer.click()
    await expect(page).toHaveURL(origin + '/admin/projects')
    await expect(drawer).toBeHidden()
    await page.goForward()
    await expect(drawer).toBeVisible()
    await page.mouse.click(20, 150)
    await expect(page).toHaveURL(origin + '/admin/projects')
    await expect(drawer).toBeHidden()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: '收起二级菜单' }).click()
    const firstCell = table.getByRole('row').nth(1).locator(':scope > :first-child')
    await expect(firstCell.getByText(removed.id, { exact: true })).toBeVisible()
    await projectLink.click()
    await expect(drawer.getByRole('heading', { name: removed.name })).toBeVisible()
    await expect.poll(() => drawer.evaluate(dialog => Math.round(dialog.getBoundingClientRect().width))).toBe(390)
    const directPage = await page.context().newPage()
    await directPage.goto(detailPath)
    const directDrawer = directPage.getByRole('dialog', { name: '项目详情' })
    await expect(directDrawer.getByRole('heading', { name: removed.name })).toBeVisible()
    await directDrawer.getByRole('button', { name: '关闭弹窗' }).click()
    await expect(directPage).toHaveURL(origin + '/admin/projects')
    await expect(directPage.getByRole('table', { name: '项目记录' })).toBeVisible()

    const memberPage = await browser.newPage()
    try {
      await login(member, memberPage)
      await memberPage.goto(detailPath)
      await expect(memberPage.getByRole('heading', { name: '没有后台管理权限' })).toBeVisible()
    } finally {
      await memberPage.close()
    }
  }))

test('外部技能来源展示同步明细、失败重试和排除名单', async ({ page }) =>
  withManagedAdmin(page, async ({ origin }) => {
    const root = origin + '/api/v1/admin/market/sources'
    let source = { kind: 'skill', sourceType: 'repository', sourceCode: 'example', name: '团队技能库', gitProvider: 'github',
      repoUrl: 'https://github.com/example/repo', defaultBranch: 'main', enabled: false, sortOrder: 1,
      skillsRoot: 'skills', syncStatus: 'failed', skillCount: 1, publishedCount: 0, lastSyncedAt: '2026-01-01T09:00:00Z' }
    const task = { ...source, id: '123', sourceName: source.name, repoRef: 'main', internalBranch: 'external/example',
      triggerType: 'manual', parentTaskId: null, operatorUsername: 'reviewer', upstreamCommit: 'a'.repeat(40),
      beforeCommit: null, afterCommit: null, status: 'failed', phase: 'finished', totalCount: 1, createdCount: 0,
      updatedCount: 0, unchangedCount: 0, unlistedCount: 0, relistedCount: 0, skippedCount: 0, failedCount: 1,
      createdAt: source.lastSyncedAt, startedAt: source.lastSyncedAt, finishedAt: source.lastSyncedAt, errorMessage: '校验失败（MARKET_GIT_CREDENTIAL_REQUIRED）' }
    const detail = { id: '45', marketItemId: null, skillCode: 'weekly', skillName: '周报', repoPath: 'skills/weekly',
      action: 'create', status: 'failed', beforeVersion: null, afterVersion: null, beforeStatus: null, afterStatus: null,
      beforeContentHash: null, afterContentHash: null, beforeCommit: null, afterCommit: null, beforeMetadata: null,
      afterMetadata: null, errorCode: 'INVALID_ENTRY', message: '缺少入口文件' }
    const retry = { ...task, id: '124', triggerType: 'retry', parentTaskId: task.id, status: 'running', phase: 'scanning',
      errorMessage: null, failedCount: 0, finishedAt: null }
    let polls = 0
    let blocked = false
    let query = new URLSearchParams()
    const ok = (data: object) => ({ json: { success: true, data } })
    await page.route(root, route => route.fulfill(ok({ sources: [source], canManage: true })))
    await page.route(root + '/example', route => {
      expect(route.request().postDataJSON()).toEqual({ enabled: !source.enabled })
      expect(route.request().method()).toBe('PATCH')
      source = { ...source, enabled: !source.enabled }
      return route.fulfill(ok(source))
    })
    await page.route(root + '/example/**', route => {
      const request = route.request()
      const url = new URL(request.url())
      const path = url.pathname.split('/example/')[1]
      if (path === 'sync-tasks' && request.method() === 'GET') {
        query = url.searchParams
        return route.fulfill(ok({ items: [source.syncStatus === 'running' ? retry : task], total: 1 }))
      }
      if (path === 'sync-tasks' && request.method() === 'POST') return route.fulfill(ok(task))
      if (path === 'sync-tasks/123') return route.fulfill(ok({ task, details: [detail] }))
      if (path === 'sync-tasks/123/retry' && request.method() === 'POST') return route.fulfill(ok(retry))
      if (path === 'sync-tasks/124') {
        if (++polls === 1) return route.fulfill(ok({ task: retry, details: [] }))
        source = { ...source, publishedCount: 1, syncStatus: 'success' }
        return route.fulfill(ok({
          task: { ...retry, status: 'success', phase: 'finished', createdCount: 1 },
          details: [{ ...detail, marketItemId: '20', status: 'success', afterVersion: 1, afterStatus: 'published',
            afterCommit: 'b'.repeat(40), errorCode: null, message: null }],
        }))
      }
      if (path === 'items/20/sources' && url.searchParams.get('version') === '1') {
        return route.fulfill(ok({ commit: 'b'.repeat(40), directories: [], files: [
          { path: 'SKILL.md', content: Buffer.from('预览周报正文').toString('base64') },
        ] }))
      }
      if (path === 'exclusions' && request.method() === 'GET') {
        return route.fulfill(ok({ items: blocked ? [{ skillCode: 'weekly', reason: '暂停维护' }] : [] }))
      }
      if (path === 'exclusions' && request.method() === 'POST') {
        expect(request.postDataJSON()).toEqual({ skillCode: 'weekly', reason: '暂停维护' })
        blocked = true
      } else if (path === 'exclusions' && url.searchParams.get('skillCode') === 'weekly' && request.method() === 'DELETE') blocked = false
      else return route.abort()
      return route.fulfill(ok({ skillCode: 'weekly' }))
    })
    await page.goto(origin + '/admin/market/sources')
    const row = page.getByRole('row', { name: /团队技能库/ })
    await expect(row).toContainText('失败')
    await expect(row).toContainText('市场不可见')
    await row.getByRole('button', { name: 'example', exact: true }).click()
    const sourceDetails = page.getByRole('dialog', { name: '市场来源详情' })
    await expect(sourceDetails.getByText('失败', { exact: true })).toBeVisible()
    await expect(sourceDetails.getByText('external/example', { exact: true })).toBeVisible()
    await expect(sourceDetails.getByText('实际扫描目录')).toBeVisible()
    await sourceDetails.getByRole('button', { name: '关闭', exact: true }).last().click()
    await row.getByRole('button', { name: '修改 团队技能库' }).click()
    const edit = page.getByRole('dialog', { name: '修改市场来源' })
    await expect(edit.getByLabel('技能根目录')).toHaveValue('skills')
    await expect(edit.getByLabel('本地版本分支')).toHaveValue('external/example')
    await expect(edit.getByLabel('本地版本分支')).not.toBeEditable()
    await edit.getByRole('button', { name: '取消' }).click()
    const syncButton = row.getByRole('button', { name: '同步 团队技能库', exact: true })
    await expect(syncButton).toHaveText('同步')
    await syncButton.click()
    const panel = page.getByRole('dialog', { name: '同步技能 · 团队技能库' })
    await expectRightDrawer(page, panel)
    await panel.getByRole('button', { name: '开始同步' }).click()
    await expect(panel.getByRole('status')).toContainText('校验失败')
    await expect(panel.getByRole('status')).toContainText('公开仓库无需凭据，可直接重试')
    await panel.getByRole('button', { name: '返回记录' }).click()
    await panel.getByLabel('同步状态').selectOption('failed')
    await panel.getByLabel('操作人').fill('reviewer')
    await panel.getByRole('button', { name: '查询', exact: true }).click()
    await expect.poll(() => query.get('operator')).toBe('reviewer')
    expect(query.get('status')).toBe('failed')
    await panel.getByRole('button', { name: '查看详情' }).click()
    await panel.getByText('周报', { exact: true }).click()
    await expect(panel).toContainText('缺少入口文件')
    await panel.getByRole('button', { name: '重试同步' }).click()
    await expect(panel.getByRole('progressbar')).toBeVisible()
    await expect(panel.getByRole('status')).toContainText('成功')
    await expect(panel).toContainText('同步已完成，来源仍未启用')
    expect(source.enabled).toBe(false)
    await panel.getByText('周报', { exact: true }).click()
    await panel.getByRole('button', { name: '预览文件 v1' }).click()
    const preview = page.getByRole('dialog', { name: '预览周报 v1' })
    await expect(preview).toContainText('预览周报正文')
    await expect(preview.getByRole('button', { name: /下载|安装/ })).toHaveCount(0)
    await preview.getByRole('button', { name: '关闭弹窗' }).click()
    await panel.getByRole('button', { name: '启用来源' }).click()
    const confirm = page.getByRole('dialog', { name: '启用市场来源' })
    await expect(confirm).toContainText('已上架的 1 张卡片')
    await confirm.getByRole('button', { name: '确认启用' }).click()
    await expect(panel).toContainText('市场已启用')
    expect(source.enabled).toBe(true)
    await page.setViewportSize({ width: 390, height: 800 })
    await expectRightDrawer(page, panel)
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    // Reopen while a subsequent sync runs. Disabling visibility must leave the task alone.
    source = { ...source, syncStatus: 'running' }
    await page.reload()
    await expect(row).toContainText('已上架 1 / 总计 1')
    await syncButton.click()
    await expect(panel.getByRole('button', { name: '同步中…' })).toBeDisabled()
    await expect(panel.getByRole('button', { name: '强制同步' })).toBeDisabled()
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await panel.getByRole('button', { name: '停用来源' }).click()
    await page.getByRole('button', { name: '确认停用' }).click()
    await expect(panel).toContainText('市场不可见')
    await expect(panel.getByRole('progressbar')).toBeVisible()
    expect(source.enabled).toBe(false)
    source = { ...source, syncStatus: 'success' }
    await panel.getByRole('button', { name: '排除名单', exact: true }).click()
    await panel.getByLabel('技能代号').fill('weekly')
    await panel.getByLabel('排除原因').fill('暂停维护')
    await panel.getByRole('button', { name: '加入排除名单' }).click()
    await expect(panel.getByRole('listitem')).toContainText('暂停维护')
    await panel.getByRole('button', { name: '解除排除 weekly' }).click()
    await expect(panel.getByText('暂无排除项')).toBeVisible()
    expect(blocked).toBe(false)
  }))

test('插件市场卡片独立管理并在来源配置中提供插件同步', async ({ page }) =>
  withManagedAdmin(page, async ({ origin }) => {
    await page.goto(origin + '/admin')
    const plugins = await openAdminGroup(page, '插件管理')
    await plugins.getByRole('link', { name: '市场插件列表' }).click()
    await expect(page).toHaveURL(origin + '/admin/plugins')
    await expect(page.getByRole('region', { name: '市场插件列表' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: '面包屑' }).getByRole('link', { name: '插件管理' })).toBeVisible()
    const session = await page.request.get(origin + '/api/v1/auth/session')
    const { data: { context } } = await session.json()
    const headers = { Origin: origin, 'X-Agent-Session-Context': context }
    const result = await page.request.post(origin + '/api/v1/admin/market/sources', {
      headers, data: { sourceCode: 'plugins-team', name: '团队插件源', sourceType: 'repository',
        kind: 'plugin', gitProvider: 'github', repoUrl: 'https://github.com/openai/plugins', defaultBranch: 'main', pluginsRoot: 'plugins' },
    })
    await expect(result).toBeOK()
    await page.goto(origin + '/admin/market/sources')
    const tasks = origin + '/api/v1/admin/market/sources/plugins-team/sync-tasks'
    const time = '2026-01-01T09:00:00Z'
    const unchanged = { id: '123', sourceCode: 'plugins-team', sourceName: '团队插件源', repoRef: 'main',
      repoUrl: 'https://github.com/openai/plugins', skillsRoot: 'plugins', internalBranch: 'external/plugins-team',
      triggerType: 'manual', parentTaskId: null, operatorUsername: 'reviewer', upstreamCommit: 'a'.repeat(40),
      beforeCommit: 'b'.repeat(40), afterCommit: 'b'.repeat(40), status: 'success', phase: 'finished', totalCount: 0,
      createdCount: 0, updatedCount: 0, unchangedCount: 0, unlistedCount: 0, relistedCount: 0, skippedCount: 0,
      failedCount: 0, createdAt: time, startedAt: time, finishedAt: time, errorMessage: null, noChanges: true }
    const forced = { ...unchanged, id: '124', noChanges: false, force: true, totalCount: 1, unchangedCount: 1 }
    const ok = (data: object) => ({ json: { success: true, data } })
    let starts = 0
    await page.route(tasks + '**', route => {
      const request = route.request()
      if (request.method() === 'POST') {
        expect(request.postDataJSON()).toEqual(starts === 0 ? {} : { force: true })
        return route.fulfill(ok(++starts === 1 ? unchanged : forced))
      }
      if (request.url().startsWith(tasks + '/')) {
        const task = request.url().endsWith('/123') ? unchanged : forced
        return route.fulfill(ok({ task, details: [] }))
      }
      return route.fulfill(ok({ items: starts ? [unchanged] : [], total: starts }))
    })
    const syncButton = page.getByRole('button', { name: '同步 团队插件源', exact: true })
    await expect(syncButton).toHaveText('同步')
    await syncButton.click()
    const sync = page.getByRole('dialog', { name: '同步插件 · 团队插件源' })
    await expect(sync).toContainText('扫描 main · plugins')
    await expect(sync.getByRole('button', { name: '开始同步' })).toBeEnabled()
    await expect(sync).toContainText('市场不可见')
    await sync.getByRole('button', { name: '开始同步' }).click()
    await expect(sync.getByRole('status')).toContainText('上游仓库未发生变化，无需重复同步。')
    await expect(sync).not.toContainText('共 0 个')
    await expect(sync.getByLabel('搜索同步明细')).toHaveCount(0)
    await sync.getByRole('button', { name: '返回记录' }).click()
    await expect(sync.getByRole('article')).toContainText('手动同步 #123 · 无变化')
    await sync.getByRole('button', { name: '强制同步' }).click()
    await expect(sync.getByRole('status')).toContainText('强制同步 #124 · 成功')
    await expect(sync.getByRole('status')).toContainText('未变化 1')
    await sync.getByRole('button', { name: '排除名单' }).click()
    await expect(sync.getByLabel('插件代号', { exact: true })).toBeVisible()
    await page.goto(origin + '/admin/plugins')
    await page.getByRole('button', { name: '新建卡片' }).click()
    const editor = page.getByRole('dialog', { name: '新建卡片' })
    await expect(editor).toContainText('.codex-plugin/plugin.json')
    await editor.getByLabel('来源', { exact: true }).selectOption('plugins-team')
    await editor.getByLabel('插件名称').fill('插件草稿')
    await editor.getByLabel('简介').fill('检查插件卡片代号')
    await editor.getByLabel('仓库内路径').fill('plugins/weekly')
    const created = page.waitForResponse(response => response.url() === origin + '/api/v1/admin/plugins/items' && response.request().method() === 'POST')
    await editor.getByRole('button', { name: '保存卡片' }).click()
    const { data: card } = await (await created).json()
    const row = page.getByRole('row').filter({ hasText: '插件草稿' })
    await expect(row).toContainText('weekly')
    const code = row.getByRole('button', { name: 'weekly' })
    await code.press('Enter')
    await expect(page.getByRole('dialog', { name: '卡片详情' })).toContainText('插件草稿')
    await page.keyboard.press('Escape')
    await expect(code).toBeFocused()
    await row.getByRole('button', { name: '修改 插件草稿' }).click()
    const edit = page.getByRole('dialog', { name: '修改卡片' })
    await edit.getByLabel('作者：', { exact: true }).fill('插件团队')
    const target = origin + '/api/v1/admin/plugins/items/' + card.id
    await expect(await page.request.patch(target, { headers, data: { summary: '另一位管理员提交的简介', expectedRevision: card.revision } })).toBeOK()
    const stale = page.waitForResponse(response => response.url() === target && response.request().method() === 'PATCH')
    await edit.getByRole('button', { name: '保存卡片' }).click()
    expect((await stale).status()).toBe(409)
    expect((await stale).request().postDataJSON()).toEqual({ authorName: '插件团队', expectedRevision: card.revision })
    await expect(edit.getByRole('alert').filter({ hasText: '卡片已变更' })).toBeVisible()
    await page.keyboard.press('Escape')
    await row.getByRole('button', { name: '修改 插件草稿' }).click()
    await expect(edit.getByLabel('简介')).toHaveValue('另一位管理员提交的简介')
    await page.keyboard.press('Escape')
    await row.getByRole('checkbox', { name: '选择 插件草稿' }).check()
    await page.getByRole('button', { name: '删除', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '删除插件卡片' })
    await expect(dialog).toContainText('weekly')
    await dialog.getByRole('button', { name: '确认删除 1 张插件卡片' }).click()
    await expect(row).toHaveCount(0)
  }))
